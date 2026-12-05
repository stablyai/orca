import { BROWSER_GRAB_SELECTED_ATTRIBUTE } from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'

/** Selection highlight tracking and additive marker management for the guest grab overlay. */
export const GRAB_GUEST_SELECTION_TRACKING_SCRIPT = `  var selectedAttribute = ${JSON.stringify(BROWSER_GRAB_SELECTED_ATTRIBUTE)};
  var selectedEl = null;
  var selectedValue = null;
  var previousSelectedValue = null;
  var frozenFrame = 0;
  var frozenResizeObserver = null;
  var frozenScrollRoots = [];
  var frozenFrameWindows = [];

  function refreshFrozenHighlight() {
    frozenFrame = 0;
    if (selectedEl && selectedEl.isConnected && frameChain(selectedEl)) {
      updateHighlight(selectedEl);
    } else {
      highlightBox.style.display = 'none';
      hoverLabel.style.display = 'none';
    }
  }

  function scheduleFrozenHighlight() {
    if (!frozenFrame) frozenFrame = requestAnimationFrame(refreshFrozenHighlight);
  }

  function stopTrackingSelection() {
    window.removeEventListener('scroll', scheduleFrozenHighlight, true);
    frozenScrollRoots.forEach(function(root) { root.removeEventListener('scroll', scheduleFrozenHighlight, true); });
    frozenScrollRoots = [];
    frozenFrameWindows.forEach(function(win) { win.removeEventListener('resize', scheduleFrozenHighlight); });
    frozenFrameWindows = [];
    window.removeEventListener('resize', scheduleFrozenHighlight, true);
    if (frozenResizeObserver) frozenResizeObserver.disconnect();
    frozenResizeObserver = null;
    if (frozenFrame) cancelAnimationFrame(frozenFrame);
    frozenFrame = 0;
    if (selectedEl && selectedEl.getAttribute(selectedAttribute) === selectedValue) {
      try {
        if (previousSelectedValue === null) selectedEl.removeAttribute(selectedAttribute);
        else selectedEl.setAttribute(selectedAttribute, previousSelectedValue);
      } catch(e) {}
    }
    selectedEl = null;
    selectedValue = null;
    previousSelectedValue = null;
  }

  var tempAdditiveMark = null;
  function clearTempAdditiveMark() {
    if (!tempAdditiveMark) return;
    try {
      if (tempAdditiveMark.el.getAttribute(selectedAttribute) === tempAdditiveMark.value) {
        if (tempAdditiveMark.prev === null) tempAdditiveMark.el.removeAttribute(selectedAttribute);
        else tempAdditiveMark.el.setAttribute(selectedAttribute, tempAdditiveMark.prev);
      }
    } catch (e) {}
    tempAdditiveMark = null;
  }

  function applyFrozenSelection(el, selectionId) {
    stopTrackingSelection();
    selectedEl = el;
    if (!selectedEl) return;
    previousSelectedValue = selectedEl.getAttribute(selectedAttribute);
    selectedValue = selectionId;
    selectedEl.setAttribute(selectedAttribute, selectionId);
    highlightBox.style.transition = 'none';
    window.addEventListener('scroll', scheduleFrozenHighlight, true);
    frozenScrollRoots = scrollRootsAbove(selectedEl);
    frozenScrollRoots.forEach(function(root) { root.addEventListener('scroll', scheduleFrozenHighlight, true); });
    frozenFrameWindows = frameWindowsAbove(selectedEl);
    frozenFrameWindows.forEach(function(win) { win.addEventListener('resize', scheduleFrozenHighlight); });
    window.addEventListener('resize', scheduleFrozenHighlight, true);
    if (typeof ResizeObserver === 'function') {
      frozenResizeObserver = new ResizeObserver(scheduleFrozenHighlight);
      frozenResizeObserver.observe(selectedEl, { box: 'border-box' });
      if (selectedEl !== document.documentElement) frozenResizeObserver.observe(document.documentElement);
    }
  }
`
