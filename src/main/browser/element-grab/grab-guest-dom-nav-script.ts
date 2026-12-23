import { KEYBOARD_NAV_POINTER_THRESHOLD_PX } from '../../../shared/browser/element-grab/browser-dom-navigation'

const MAX_DESCENT_HISTORY = 64

/** DOM hierarchy navigator injected into the guest grab overlay script scope. */
export const GRAB_GUEST_DOM_NAV_SCRIPT = `  var NAV_SKIP_TAGS = { HTML: 1, BODY: 1, HEAD: 1, SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, LINK: 1, META: 1 };
  var NAV_POINTER_THRESHOLD_SQ = ${KEYBOARD_NAV_POINTER_THRESHOLD_PX * KEYBOARD_NAV_POINTER_THRESHOLD_PX};
  var navActive = false;
  var navPointerAnchor = null;
  var navDescentHistory = [];

  function isSelectableNavEl(el) {
    if (!el || !pickerFrameDom.isConnected(el) || el.nodeType !== 1) return false;
    var tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (NAV_SKIP_TAGS[tag]) return false;
    if (el.id === '__orca-grab-host' || (el.hasAttribute && el.hasAttribute('data-orca-browser-annotation-overlay'))) return false;
    return true;
  }

  function hasVisibleNavBox(el) {
    try {
      var r = el.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    } catch (e) {
      return false;
    }
  }

  function findFirstSelectableChild(el) {
    var lists = [];
    try {
      var shadow = pickerFrameDom.shadowRoot(el);
      if (shadow && shadow.children && shadow.children.length > 0) {
        lists.push(shadow.children);
      }
    } catch (e) {}
    if (el.children) lists.push(el.children);
    var fallback = null;
    for (var l = 0; l < lists.length; l++) {
      var list = lists[l];
      for (var i = 0; i < list.length; i++) {
        var child = list[i];
        if (!isSelectableNavEl(child)) continue;
        if (!fallback) fallback = child;
        if (hasVisibleNavBox(child)) return child;
      }
    }
    return fallback;
  }

  function findSelectableSibling(el, dir) {
    var cursor = dir === 'left' ? el.previousElementSibling : el.nextElementSibling;
    var fallback = null;
    while (cursor) {
      if (isSelectableNavEl(cursor)) {
        if (!fallback) fallback = cursor;
        if (hasVisibleNavBox(cursor)) return cursor;
      }
      cursor = dir === 'left' ? cursor.previousElementSibling : cursor.nextElementSibling;
    }
    return fallback;
  }

  function resetDomNav() {
    navActive = false;
    navPointerAnchor = null;
    navDescentHistory = [];
  }

  function stepDomNav(direction, seedEl) {
    var base = (currentEl && isSelectableNavEl(currentEl)) ? currentEl : (isSelectableNavEl(seedEl) ? seedEl : null);
    if (!base) return null;
    var next = null;
    if (direction === 'up') {
      var parent = composedParent(base);
      while (parent && !isSelectableNavEl(parent)) {
        var parentDoc = pickerFrameDom.ownerDocument(parent);
        if (parentDoc && (parent === parentDoc.body || parent === parentDoc.documentElement)) {
          parent = null;
          break;
        }
        parent = composedParent(parent);
      }
      if (parent) {
        if (navDescentHistory.length >= ${MAX_DESCENT_HISTORY}) navDescentHistory.shift();
        navDescentHistory.push(base);
        next = parent;
      }
    } else if (direction === 'down') {
      while (navDescentHistory.length > 0) {
        var remembered = navDescentHistory.pop();
        if (isSelectableNavEl(remembered) && composedParent(remembered) === base) {
          next = remembered;
          break;
        }
      }
      if (!next) next = findFirstSelectableChild(base);
    } else if (direction === 'left' || direction === 'right') {
      next = findSelectableSibling(base, direction);
      if (next) navDescentHistory = [];
    }
    if (!navActive && lastPointer) {
      navPointerAnchor = { x: lastPointer.x, y: lastPointer.y };
    }
    navActive = true;
    return next || base;
  }

  function isGuestTypingFocus() {
    var active = document.activeElement;
    try {
      while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
    } catch (e) {}
    if (!active) return false;
    if (active.isContentEditable) return true;
    var tag = active.tagName || '';
    if (/^(TEXTAREA|SELECT|IFRAME|FRAME|OBJECT|EMBED)$/.test(tag)) return true;
    if (tag === 'INPUT') {
      var type = (active.type || '').toLowerCase();
      return ['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'file', 'color', 'range', 'hidden'].indexOf(type) === -1;
    }
    return false;
  }

  function onOverlayKeyDown(e) {
    if (!e.isTrusted || e.isComposing || e.keyCode === 229 || isGuestTypingFocus()) return;
    var key = e.key;
    if ((key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var dir = key === 'ArrowUp' ? 'up' : key === 'ArrowDown' ? 'down' : key === 'ArrowLeft' ? 'left' : 'right';
      var seed = currentEl || (lastPointer ? hitAt(lastPointer.x, lastPointer.y) : null);
      var target = stepDomNav(dir, seed);
      if (target) {
        e.preventDefault();
        e.stopImmediatePropagation();
        updateHighlight(target);
      }
      return;
    }
    if (key === 'Enter' && !e.altKey && currentEl && isSelectableNavEl(currentEl)) {
      var keyboardPick = { type: 'click', clientX: lastPointer ? lastPointer.x : 0, clientY: lastPointer ? lastPointer.y : 0, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, __orcaKeyboardPick: true };
      if (grab.handlePickEvent(keyboardPick)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }
  }
`
