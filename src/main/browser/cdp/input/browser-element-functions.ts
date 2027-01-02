import { PASSWORD_VALUE_MASK } from '../snapshots/password-ax-mask'

// Page functions for Runtime.callFunctionOn; `this` is the element the agent's ref resolved to.
// A returned string is the reason the element cannot take the action.

export const FILL_ELEMENT_FUNCTION = `function (value) {
  const isTextField = (node) =>
    node?.localName === 'textarea' ||
    (node?.localName === 'input' && !/^(hidden|button|checkbox|radio|file|image|reset|submit)$/i.test(node.type));
  const findTextField = (root) => Array.from(root?.querySelectorAll?.('input, textarea') ?? []).find(isTextField) ?? null;
  let target = this;
  // Spinbutton wrappers can take the ref while another input owns the value.
  if (!isTextField(target) && target.getAttribute?.('role') === 'spinbutton') {
    const root = target.getRootNode();
    for (const id of (target.getAttribute('aria-controls') ?? '').split(/\\s+/).filter(Boolean)) {
      const controlled = root.getElementById?.(id) ?? null;
      const field = isTextField(controlled) ? controlled : findTextField(controlled);
      if (field) { target = field; break; }
    }
    if (target === this) target = findTextField(this) ?? this;
  }
  if (target.matches?.(':disabled')) return 'it is disabled';
  if (target.isContentEditable && !isTextField(target)) {
    // Rich editors revert direct DOM writes; browser edit transactions keep their models in sync.
    target.focus();
    // The edit lands wherever focus is, so a focus handler that moved it must stop the write.
    const active = target.getRootNode().activeElement;
    if (!active || !(active === target || active.contains(target) || target.contains(active))) {
      return 'it gave its focus to another element';
    }
    const selection = target.ownerDocument.defaultView?.getSelection?.();
    if (!selection) return 'its text selection is unavailable';
    selection.selectAllChildren(target);
    let edited = false;
    try {
      edited = target.ownerDocument.execCommand(value.length === 0 ? 'delete' : 'insertText', false, value) === true;
    } catch {}
    return edited ? null : 'the browser editing command failed';
  }
  if (target.localName === 'select') return 'it is a <select>; use select instead';
  if (!isTextField(target)) return 'it is not a text field or editable element';
  if (target.readOnly) return 'it is read-only';
  target.focus();
  if (!target.isConnected) return 'the page replaced it when it took focus; take a new snapshot';
  const nativeSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')?.set;
  const setValue = (next) => (nativeSetter ? nativeSetter.call(target, next) : (target.value = next));
  const previous = target.value;
  setValue(value);
  // Sanitizing fields (number, email, date) empty a value they cannot hold; handlers may clear it later.
  if (value !== '' && target.value === '') {
    setValue(previous);
    return 'the field rejected this value';
  }
  target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  target.dispatchEvent(new Event('change', { bubbles: true }));
  return null;
}`

export const FOCUS_ELEMENT_FUNCTION = `function () {
  // Focus would stay where it was and send the next typed text to that field.
  if (this.matches(':disabled')) return 'it is disabled';
  const root = this.getRootNode();
  const before = root.activeElement;
  let moved = false;
  const onFocus = () => { moved = true; };
  root.addEventListener('focus', onFocus, true);
  try { this.focus(); } finally { root.removeEventListener('focus', onFocus, true); }
  const active = root.activeElement;
  // The page may hand focus on to another field, and an element's own focus() may do so later.
  if (moved || active !== before) return null;
  if (this instanceof HTMLElement && this.focus !== HTMLElement.prototype.focus) return null;
  // Nothing moves if focus is already in the element, in a label's field or in the editor around it.
  if (this.contains(active) || (this.localName === 'label' && active && active === this.control)) return null;
  if ((active?.isContentEditable || active?.editContext) && active.contains(this)) return null;
  // Drawn editors take text through a hidden field beside the lines, and some draw on a canvas.
  if (this.closest('.monaco-editor, .CodeMirror, .ace_editor, .xterm')?.contains(active)) return null;
  if (this.localName === 'canvas') return null;
  return 'it did not take focus';
}`

// Returns whether an editable element holds focus, so a select-all shortcut would stay inside it.
export const SELECT_ALL_ELEMENT_FUNCTION = `function () {
  this.focus();
  const active = this.getRootNode().activeElement;
  const selectable = typeof this.select === 'function';
  // Monaco takes its text through an EditContext, which leaves the element itself not editable.
  const editable = selectable || this.isContentEditable || Boolean(this.editContext);
  const focused = editable && (active === this || this.contains(active));
  if (selectable) { this.select(); return focused; }
  const selection = this.ownerDocument.defaultView?.getSelection?.();
  if (!selection) return 'its text selection is unavailable';
  selection.selectAllChildren(this);
  return focused;
}`

export const SELECT_OPTION_TARGET_FUNCTION = `function (wanted) {
  if (this.localName !== 'select') {
    const role = this.getAttribute?.('role');
    return 'it is ' + (role ? 'a ' + role : '<' + this.localName + '>') + ', not a <select>; click it and choose the option instead';
  }
  if (this.matches(':disabled')) return 'it is disabled';
  // A person can't pick a disabled option, and the form would leave it out.
  const matches = Array.from(this.options).filter((option) =>
    option.value === wanted || option.label.trim() === wanted || option.text === wanted);
  return matches.length > 0 && matches.every((option) => option.matches(':disabled'))
    ? 'its option ' + JSON.stringify(matches[0].label) + ' is disabled'
    : null;
}`

// Why a checkbox, radio or switch is not as asked after the click that should have set it, or null. A page can refuse the
// change, and one that saves it first sets it a moment later. Null also for what can't be read, such as a replaced element.
export const CHECKED_STATE_FUNCTION = `async function (wanted) {
  const box = this.control ?? this;
  const refused = () => box.isConnected && !box.disabled && !wanted ===
    (typeof box.checked === 'boolean' ? box.checked : { true: true, false: false }[box.getAttribute?.('aria-checked')]);
  const end = performance.now() + 1000;
  while (refused() && performance.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return refused() ? 'the page kept it ' + (wanted ? 'unchecked' : 'checked') : null;
}`

// Scrolls what a mouse wheel in the middle of the view would reach. Instant, because the next scroll
// would cut a smooth one short. Returns false in a selected iframe if the outer page has to scroll.
export const SCROLL_VIEW_FUNCTION = `function (distance) {
  const doc = this.ownerDocument;
  const view = doc.defaultView;
  const by = { top: distance, behavior: 'instant' };
  const scrollPage = () => {
    if (view !== view.top) return false;
    view.scrollBy(by);
    return true;
  };
  const overflow = (node) => view.getComputedStyle(node).overflowY;
  const page = doc.scrollingElement ?? this;
  const pageOverflow = overflow(this) === 'visible' && doc.body ? overflow(doc.body) : overflow(this);
  if (page.scrollHeight - page.clientHeight > 1 && !/hidden|clip/.test(pageOverflow)) return scrollPage();
  const x = view.innerWidth / 2;
  const y = view.innerHeight / 2;
  let node = doc.elementFromPoint(x, y);
  for (let inner; (inner = node?.shadowRoot?.elementFromPoint(x, y)) && inner !== node; ) node = inner;
  let hasPanel = false;
  for (; node && node !== page; node = node.assignedSlot ?? node.parentElement ?? node.getRootNode().host) {
    const style = view.getComputedStyle(node);
    if (/auto|scroll/.test(style.overflowY) && node.scrollHeight - node.clientHeight > 1) {
      // Also at its end: the page locked behind a dialog must not move instead.
      hasPanel = true;
      const before = node.scrollTop;
      node.scrollBy(by);
      if (node.scrollTop !== before || /contain|none/.test(style.overscrollBehaviorY)) break;
    }
    // A fixed dialog does not scroll with the panel it sits in.
    if (style.position === 'fixed') break;
  }
  return hasPanel || scrollPage();
}`

// Returns true for a file input; anything else is clicked so the picker it opens can be caught.
export const FILE_UPLOAD_TARGET_FUNCTION = `function () {
  if (this.matches(':disabled')) return 'it is disabled';
  if (this.localName === 'input' && this.type === 'file') return true;
  // SVG controls have no click(); a dispatched click still reaches their handlers.
  if (typeof this.click === 'function') this.click();
  else this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
  return false;
}`

export const FILE_INPUT_FRAME_URL_FUNCTION = `function () {
  return this.ownerDocument.URL;
}`

// Returns `{ value }` (object, not string) so callElementFunction does not treat the value as an error.
export const READ_ELEMENT_VALUE_FUNCTION = `function () {
  const value = typeof this.value === 'string' ? this.value : '';
  if (this.localName?.toLowerCase() === 'input' && this.type === 'password') {
    return { value: value.length > 0 ? ${JSON.stringify(PASSWORD_VALUE_MASK)} : '' };
  }
  return { value };
}`

// Returns the element's middle, counted from the page, after scrolling there if allowed and needed.
// A frame of another origin hides its place from script: reachesPage is then false.
export const ELEMENT_MIDDLE_FUNCTION = `function (mayScroll) {
  // A hollow element is hit only through its parent. Its other ancestors are hit even when a panel clips it.
  const isInView = (node, x, y) => {
    const parent = node.ownerSVGElement ?? node.parentElement;
    const hit = node.getRootNode().elementFromPoint(x, y);
    if (hit === null || node.contains(hit)) return hit !== null;
    return hit === parent && node.ownerDocument.defaultView.getComputedStyle(node).visibility === 'visible';
  };
  const locate = () => {
    // The box around a wrapped link can have its middle beside every line.
    const box = [...this.getClientRects()].reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    let x = box.x + box.width / 2;
    let y = box.y + box.height / 2;
    let inView = isInView(this, x, y);
    let view = this.ownerDocument.defaultView;
    for (let frame = view.frameElement; frame; frame = view.frameElement) {
      view = frame.ownerDocument.defaultView;
      const outer = frame.getBoundingClientRect();
      const { paddingLeft, paddingTop } = view.getComputedStyle(frame);
      const left = frame.clientLeft + parseFloat(paddingLeft);
      const top = frame.clientTop + parseFloat(paddingTop);
      x = outer.x + (left + x) * (outer.width / frame.offsetWidth || 1);
      y = outer.y + (top + y) * (outer.height / frame.offsetHeight || 1);
      inView &&= isInView(frame, x, y);
    }
    return { x, y, inView, reachesPage: view === view.top };
  };
  if (this.getClientRects().length === 0) return 'it is not visible';
  const place = locate();
  if (place.inView || !mayScroll) return place;
  // The least scrolling first: centering can push the other element of a drag under a sticky header.
  this.scrollIntoViewIfNeeded(true);
  const nearest = locate();
  if (nearest.inView) return nearest;
  this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  return locate();
}`
