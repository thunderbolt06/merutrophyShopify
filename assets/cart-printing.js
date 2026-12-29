/*
  Paid printing. See snippets/printing.liquid for how the charges are set up.

  One rule drives everything: while the base charge is in the cart there is exactly one of it, and the
  per-piece charge has the same quantity as the pieces in the cart. sync() puts the cart right and is
  safe to run at any time.
*/
(function () {
  const config = window.mtPrinting;
  if (!config) return;

  // Saved on the order and shown at checkout. The WhatsApp button after payment looks for this name:
  // see wa-lead/merutrophy-leads/extensions/whatsapp-order/src/message.js.
  const MATTER = { 'Printing matter': 'Send on WhatsApp after ordering' };
  const GENERIC_ERROR = 'Something went wrong. Please try again, or message us on WhatsApp.';

  const isPrinting = (item) => item.variant_id === config.base || item.variant_id === config.piece;
  const panel = () => document.getElementById('cart-printing');
  const root = () => document.querySelector('[data-printing-root]');

  async function request(url, options = {}) {
    const response = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...options.headers },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.description || data.message || response.status);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const postJson = (url, body) =>
    request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // Returns the changes the cart needs, or null when it is already right.
  function plan(cart, { keepKey, remove } = {}) {
    const lines = cart.items.filter(isPrinting);
    const pieces = cart.items.reduce((sum, item) => (isPrinting(item) ? sum : sum + item.quantity), 0);
    const bases = lines.filter((item) => item.variant_id === config.base);
    const pieceLines = lines.filter((item) => item.variant_id === config.piece);
    const updates = {};
    const set = (item, quantity) => {
      if (item.quantity !== quantity) updates[item.key] = quantity;
    };

    if (remove || !bases.length || !pieces) {
      lines.forEach((item) => set(item, 0));
    } else {
      const keep = bases.find((item) => item.key === keepKey) || bases[0];
      bases.forEach((item) => set(item, item === keep ? 1 : 0));
      pieceLines.forEach((item, index) => set(item, index === 0 ? pieces : 0));
      if (!pieceLines.length) updates[config.piece] = pieces;
    }
    return Object.keys(updates).length ? updates : null;
  }

  // Calls run one after another so two quick changes cannot overwrite each other.
  let queue = Promise.resolve();
  function sync(options = {}) {
    const run = queue.then(() => runSync(options));
    queue = run.catch(() => {});
    return run;
  }

  async function runSync(options) {
    const cartItems = document.querySelector('cart-items');
    const area = document.getElementById('main-cart-items');
    let cart = await request(`${routes.cart_url}.js`);
    const updates = plan(cart, options);

    if (updates) {
      if (area) area.classList.add('cart__items--disabled');
      try {
        const sections = cartItems ? cartItems.getSectionsToRender() : [];
        cart = await postJson(`${routes.cart_update_url}.js`, {
          updates,
          sections: sections.map((section) => section.section).concat(panel() ? panel().dataset.id : []),
          sections_url: window.location.pathname,
        });
        if (cartItems) renderCart(cartItems, sections, cart);
      } finally {
        if (area) area.classList.remove('cart__items--disabled');
      }
    }

    config.active = cart.items.some((item) => item.variant_id === config.base);
    if (panel()) await renderPanel(options.forcePanel, cart.sections && cart.sections[panel().dataset.id]);
    return cart;
  }

  function renderCart(cartItems, sections, cart) {
    const focusedId = document.activeElement && document.activeElement.id;
    sections.forEach(({ id, section, selector }) => {
      const container = document.getElementById(id);
      if (!container || !cart.sections || !cart.sections[section]) return;
      const target = container.querySelector(selector) || container;
      target.innerHTML = cartItems.getSectionInnerHTML(cart.sections[section], selector);
    });
    const empty = cart.item_count === 0;
    cartItems.classList.toggle('is-empty', empty);
    const footer = document.getElementById('main-cart-footer');
    if (footer) footer.classList.toggle('is-empty', empty);
    if (cartItems.updateMinOrderState) cartItems.updateMinOrderState();
    const focused = focusedId && document.getElementById(focusedId);
    if (focused && focused !== document.activeElement) focused.focus({ preventScroll: true });
  }

  // Replaces the whole panel when printing was added or removed. Otherwise just the price line changes.
  async function renderPanel(force, markup) {
    if (!markup) {
      const id = encodeURIComponent(panel().dataset.id);
      const response = await fetch(`${routes.cart_url}?section_id=${id}`, { cache: 'no-store' });
      if (!response.ok) return;
      markup = await response.text();
    }
    const html = new DOMParser().parseFromString(markup, 'text/html');
    const next = html.querySelector('[data-printing-root]');
    const current = root();
    if (!next || !current) return;
    if (force || next.dataset.state !== current.dataset.state) {
      current.replaceWith(next);
      return;
    }
    const cost = current.querySelector('[data-printing-cost]');
    const nextCost = next.querySelector('[data-printing-cost]');
    if (cost && nextCost) cost.innerHTML = nextCost.innerHTML;
  }

  function showError(message) {
    const error = root().querySelector('[data-printing-error]');
    error.textContent = message;
    error.hidden = !message;
  }

  function setBusy(busy) {
    const box = root() && root().querySelector('.cart-printing__panel');
    if (box) box.setAttribute('aria-busy', busy);
  }

  async function addPrinting() {
    showError('');
    setBusy(true);
    try {
      const added = await postJson(`${routes.cart_add_url}.js`, { id: config.base, quantity: 1, properties: MATTER });
      await sync({ keepKey: added.key, forcePanel: true });
      if (window.gtag) window.gtag('event', 'add_printing', { event_category: 'cart' });
      const remove = root().querySelector('[data-printing-remove]');
      if (remove) remove.focus({ preventScroll: true });
    } catch (error) {
      console.error('Printing:', error);
      setBusy(false);
      showError(GENERIC_ERROR);
      sync().catch(() => {});
    }
  }

  async function removePrinting() {
    setBusy(true);
    try {
      await sync({ remove: true, forcePanel: true });
      const add = root().querySelector('[data-printing-add]');
      if (add) add.focus({ preventScroll: true });
    } catch (error) {
      console.error('Printing:', error);
      setBusy(false);
      window.location.reload();
    }
  }

  document.addEventListener('click', (event) => {
    if (!root() || !root().contains(event.target)) return;
    if (event.target.closest('[data-printing-add]')) addPrinting();
    else if (event.target.closest('[data-printing-remove]')) removePrinting();
  });

  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!event.submitter || event.submitter.name !== 'checkout') return;
      if (!config.active) return;

      event.preventDefault();
      goToCheckout(form, event.submitter);
    },
    true
  );

  async function goToCheckout(form, button) {
    button.disabled = true;
    button.dataset.printingWait = '';
    try {
      // Pick up a quantity typed just before the button was tapped.
      const quantities = new FormData(form).getAll('updates[]').map((value) => parseInt(value, 10) || 0);
      if (quantities.length) await postJson(`${routes.cart_update_url}.js`, { updates: quantities });
    } catch (error) {
      console.error('Printing:', error);
    }
    try {
      await sync();
    } catch (error) {
      console.error('Printing:', error);
    }
    window.location.href = '/checkout';
  }

  // Back button: the page can come back from memory with a disabled checkout button and an old cart.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    if (panel()) window.location.reload();
    else {
      document.querySelectorAll('[data-printing-wait]').forEach((button) => {
        button.disabled = false;
        delete button.dataset.printingWait;
      });
      config.active = true;
      sync().catch(() => {});
    }
  });

  if (typeof subscribe === 'function') {
    subscribe(PUB_SUB_EVENTS.cartUpdate, () => {
      if (config.active || panel()) sync().catch((error) => console.error('Printing:', error));
    });
  }

  if (config.active) sync().catch((error) => console.error('Printing:', error));
})();
