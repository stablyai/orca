import { GRAB_PICK_CONTROL_SCRIPT } from './grab-guest-pick-control-script'
import { BROWSER_GRAB_HOVER_ATTRIBUTE } from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import { GRAB_GUEST_DOM_NAV_SCRIPT } from './grab-guest-dom-nav-script'
import { GRAB_GUEST_HOVER_TRACKING_SCRIPT } from './grab-guest-hover-tracking-script'
import { GRAB_GUEST_LABEL_PLACEMENT_SCRIPT } from './grab-guest-overlay-helpers-script'
import { GRAB_GUEST_SELECTION_TRACKING_SCRIPT } from './grab-guest-selection-tracking-script'
import { GRAB_GUEST_WHEEL_SCROLL_SCRIPT } from './grab-guest-wheel-scroll-script'

export const GRAB_GUEST_OVERLAY_SCRIPT = `  var host = document.createElement('div');
  host.id = '__orca-grab-host';
  host.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:all;cursor:crosshair;';
  document.documentElement.appendChild(host);


  var shadow = host.attachShadow({ mode: 'closed' });

  // The top layer paints the outline above modal dialogs, popovers and fullscreen elements.
  var overlay = document.createElement('div');
  overlay.popover = 'manual';
  overlay.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;';
  shadow.appendChild(overlay);

  // A light border and dark shadow keep the outline legible on arbitrary page backgrounds.
  var highlightBox = document.createElement('div');
  highlightBox.style.cssText = 'position:fixed;border:2px solid rgba(255,255,255,0.9);border-radius:3px;pointer-events:none;transition:all 0.05s ease-out;display:none;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.3),0 2px 8px rgba(0,0,0,0.15);';
  overlay.appendChild(highlightBox);

  var hoverLabel = document.createElement('div');
  hoverLabel.style.cssText = 'position:fixed;padding:3px 8px;background:rgba(30,30,30,0.92);color:#e5e5e5;font:11px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;border-radius:4px;pointer-events:none;white-space:nowrap;display:none;max-width:300px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
  overlay.appendChild(hoverLabel);

  var currentEl = null;
${GRAB_GUEST_LABEL_PLACEMENT_SCRIPT}
${GRAB_GUEST_DOM_NAV_SCRIPT}
  function updateHighlight(el, boundsCache) {
    var doc = el ? pickerFrameDom.ownerDocument(el) : null;
    var rect = el && doc && el !== doc.documentElement && el !== doc.body
      ? pickerFrameDom.rect(el, document, 'visible', boundsCache)
      : null;
    if (!rect) {
      highlightBox.style.display = 'none';
      hoverLabel.style.display = 'none';
      // A keyboard choice outlives its outline, as it does in the preload.
      currentEl = el === navEl && isSelectableNavEl(el) ? el : null;
      return;
    }
    currentEl = el;
    highlightBox.style.left = rect.x + 'px';
    highlightBox.style.top = rect.y + 'px';
    highlightBox.style.width = rect.width + 'px';
    highlightBox.style.height = rect.height + 'px';
    highlightBox.style.display = 'block';

    var tag = el.tagName.toLowerCase();
    var role = el.getAttribute('role');
    var text = getBoundedText(el, 40);
    if (text.length > 40) text = sliceCodeUnits(text, 37) + '...';
    var w = Math.round(rect.width);
    var h = Math.round(rect.height);
    var parts = [tag];
    if (role) parts.push('role=' + role);
    if (text) parts.push('"' + text + '"');
    parts.push(w + 'x' + h);
    hoverLabel.textContent = parts.join('  ');
    // Shown before placing, so its width is measurable.
    hoverLabel.style.display = 'block';
    var place = placeLabel(rect);
    hoverLabel.style.left = place.left + 'px';
    hoverLabel.style.top = place.top + 'px';
  }

  var hoverMarked = null;
  function hitAt(x, y, boundsCache) {
    // Exclude the overlay from hit testing to find the page element underneath.
    var previous = host.style.pointerEvents;
    host.style.pointerEvents = 'none';
    try {
      return pickerFrameDom.hit(document, x, y, boundsCache);
    } finally {
      host.style.pointerEvents = previous;
    }
  }

${GRAB_GUEST_HOVER_TRACKING_SCRIPT}
${GRAB_GUEST_WHEEL_SCROLL_SCRIPT}
  function onWheel(e) {
    if (e.target !== host || !e.isTrusted || !e.cancelable || e.defaultPrevented || e.ctrlKey || e.metaKey) return;
    // The host shields clicks (including over iframes), so its wheel target has no page scroller ancestors.
    lastPointer = { x: e.clientX, y: e.clientY };
    scheduleHover();
    scrollNestedWheelTarget(e, hitAt(e.clientX, e.clientY));
  }

  // Re-added per event so page window listeners, however late, go first and can cancel the wheel.
  // This stays a blocking window listener: dropping the last one makes Chromium re-walk the whole page.
  function queueWheelAfterPage() {
    window.removeEventListener('wheel', onWheel);
    window.addEventListener('wheel', onWheel, { passive: false });
  }

  // Later top-layer content stacks above the outline until it is shown again.
  function raiseOverlay(e) {
    if (e.type === 'toggle' && e.newState !== 'open') return;
    overlay.hidePopover();
    overlay.showPopover();
  }

  // Top-layer content covers the host and a modal dialog makes it inert, so the page gets that input directly.
  var PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'auxclick', 'click', 'contextmenu'];
  function onPress(e) {
    // Page-scripted clicks and keyboard activation (click detail 0, contextmenu button -1) keep their default.
    if (!e.isTrusted || (e.type === 'click' && e.detail === 0) || (e.type === 'contextmenu' && e.button === -1)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'click' || e.type === 'contextmenu') grab.handlePickEvent(e);
  }

  function stopPointerInput() {
    stopHoverTracking();
    window.removeEventListener('wheel', queueWheelAfterPage, true);
    window.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onOverlayKeyDown, true);
    PRESS_EVENTS.forEach(function(type) { window.removeEventListener(type, onPress, true); });
  }

  overlay.showPopover();
  window.addEventListener('toggle', raiseOverlay, true);
  window.addEventListener('fullscreenchange', raiseOverlay, true);
  startHoverTracking();
  window.addEventListener('wheel', queueWheelAfterPage, { capture: true, passive: false });
  queueWheelAfterPage();
  window.addEventListener('keydown', onOverlayKeyDown, true);
  PRESS_EVENTS.forEach(function(type) { window.addEventListener(type, onPress, true); });

${GRAB_GUEST_SELECTION_TRACKING_SCRIPT}
  ${GRAB_PICK_CONTROL_SCRIPT}

  var MAX_QUEUED_ADDITIVE_PICKS = 16;
  var pendingAdditivePicks = [];
  var hasAdditivePick = false;

  // Never published on window: page code cannot swap the picker, its pick or its cleanup.
  var grab = {
    // Orca's palette moved, resized or closed: re-place the label for the hovered element.
    setLabelAvoidArea: function(area) {
      labelAvoidArea = area;
      if (currentEl && selectedEl === null) updateHighlight(currentEl);
    },
    // Release pointer events while preserving the selection outline for the copy menu.
    freezeHighlight: function(selectionId) {
      pendingAdditivePicks = [];
      hasAdditivePick = false;
      stopPointerInput();
      host.style.pointerEvents = 'none';
      host.style.cursor = 'default';
      applyFrozenSelection(currentEl, selectionId);
    },
    // Routes live clicks and queues rapid additive clicks arriving between awaitClick round-trips.
    handlePickEvent: function(e) {
      if (grab.onPick) {
        grab.onPick(e);
        return true;
      }
      if (selectedEl !== null || !hasAdditivePick || e.type !== 'click' || !(e.shiftKey || e.metaKey || e.ctrlKey)) {
        return false;
      }
      if (!e.__orcaKeyboardPick) lastPointer = { x: e.clientX, y: e.clientY };
      settleHover();
      if (currentEl && isSelectableNavEl(currentEl) && pendingAdditivePicks.length < MAX_QUEUED_ADDITIVE_PICKS) {
        pendingAdditivePicks.push(currentEl);
      }
      return true;
    },
    // Set by awaitClick to receive the next pick.
    onPick: null,
    cancelAwait: null,
    cleanup: function() {
      pendingAdditivePicks = [];
      hasAdditivePick = false;
      stopPointerInput();
      window.removeEventListener('toggle', raiseOverlay, true);
      window.removeEventListener('fullscreenchange', raiseOverlay, true);
      clearTempAdditiveMark();
      stopTrackingSelection();
      resetDomNav();
      currentEl = null;
      if (hoverMarked) {
        try { hoverMarked.removeAttribute(${JSON.stringify(BROWSER_GRAB_HOVER_ATTRIBUTE)}); } catch(e) {}
      }
      hoverMarked = null;
      try { host.remove(); } catch(e) {}
    }
  };

  function resolveElementPick(el, isContext, isAdditive, resolve, reject) {
    var payload;
    try {
      payload = extractPayload(el);
    } catch (error) {
      grab.cleanup();
      reject(error instanceof Error ? error : new Error('Failed to extract element context'));
      return;
    }
    var control = pickControl(el, payload, isContext, isAdditive);
    if (isAdditive) {
      hasAdditivePick = true;
      clearTempAdditiveMark();
      tempAdditiveMark = { el: el, value: payload.page.capturedAt, prev: el.getAttribute(selectedAttribute) };
      el.setAttribute(selectedAttribute, payload.page.capturedAt);
    } else {
      grab.freezeHighlight(payload.page.capturedAt);
    }
    resolve(control);
  }

  var awaitCount = 0;
  // Resolves with the pick's private control, or a cancellation marker.
  function awaitClick() {
    if (grab.cancelAwait) grab.cancelAwait(false);
    return new Promise(function(resolve, reject) {
      while (pendingAdditivePicks.length > 0) {
        var queuedEl = pendingAdditivePicks.shift();
        if (queuedEl && isSelectableNavEl(queuedEl)) {
          currentEl = queuedEl;
          updateHighlight(queuedEl);
          resolveElementPick(queuedEl, false, true, resolve, reject);
          return;
        }
      }
      grab.onPick = function(e) {
        grab.onPick = null;
        grab.cancelAwait = null;
        host.removeAttribute('data-orca-grab-awaiting');
        if (!e.__orcaKeyboardPick) lastPointer = { x: e.clientX, y: e.clientY };
        settleHover();
        var el = currentEl;
        if (!el) {
          grab.cleanup();
          resolve({ __orcaCancelled: true });
          return;
        }
        var isContext = e.type === 'contextmenu';
        var isAdditive = !isContext && Boolean(e.shiftKey || e.metaKey || e.ctrlKey);
        resolveElementPick(el, isContext, isAdditive, resolve, reject);
      };
      grab.cancelAwait = function(removeOverlay) {
        grab.onPick = null;
        grab.cancelAwait = null;
        host.removeAttribute('data-orca-grab-awaiting');
        if (removeOverlay !== false) grab.cleanup();
        resolve({ __orcaCancelled: true, __orcaPreserveOverlay: removeOverlay === false });
      };
      // Observable readiness for automation; not an authority for anything.
      host.setAttribute('data-orca-grab-awaiting', String(++awaitCount));
    });
  }

  return function(action, argument) {
    if (action === 'teardown') {
      if (grab.cancelAwait) grab.cancelAwait();
      else grab.cleanup();
      return !host.isConnected;
    }
    // An async function returns an intrinsic Promise even when the page replaces global Promise.
    if (action === 'awaitClick') return (async function() { return await awaitClick(); })();
    if (action === 'cancelAwait') {
      if (grab.cancelAwait) grab.cancelAwait(argument);
      return true;
    }
    if (action === 'extractHover') {
      settleHover();
      if (!currentEl) return null;
      try {
        var hoverPayload = extractPayload(currentEl);
        // Names the described element, so the preload pairs this payload only with the node it hit itself.
        if (hoverMarked && hoverMarked !== currentEl) hoverMarked.removeAttribute(${JSON.stringify(BROWSER_GRAB_HOVER_ATTRIBUTE)});
        currentEl.setAttribute(${JSON.stringify(BROWSER_GRAB_HOVER_ATTRIBUTE)}, hoverPayload.page.capturedAt);
        hoverMarked = currentEl;
        return pickControl(currentEl, hoverPayload, false);
      } catch (e) {
        return null;
      }
    }
    if (action === 'navigateDom') {
      var seedEl = selectedEl || currentEl || (lastPointer ? hitAt(lastPointer.x, lastPointer.y) : null) || (tempAdditiveMark ? tempAdditiveMark.el : null);
      var stepped = stepDomNav(argument, seedEl);
      if (!stepped) return null;
      updateHighlight(stepped);
      try {
        var navPayload = extractPayload(stepped);
        if (hoverMarked && hoverMarked !== stepped) hoverMarked.removeAttribute(${JSON.stringify(BROWSER_GRAB_HOVER_ATTRIBUTE)});
        stepped.setAttribute(${JSON.stringify(BROWSER_GRAB_HOVER_ATTRIBUTE)}, navPayload.page.capturedAt);
        hoverMarked = stepped;
        if (selectedEl !== null) applyFrozenSelection(stepped, navPayload.page.capturedAt);
        return pickControl(stepped, navPayload, false, false);
      } catch (e) {
        return null;
      }
    }
    if (action === 'setLabelAvoidArea') {
      grab.setLabelAvoidArea(argument);
      return true;
    }
    return false;
  };
})()`
