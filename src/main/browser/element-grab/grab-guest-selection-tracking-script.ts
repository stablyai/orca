import { BROWSER_GRAB_SELECTED_ATTRIBUTE } from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'

/** Selection highlight tracking and additive marker management for the guest grab overlay. */
export const GRAB_GUEST_SELECTION_TRACKING_SCRIPT = `  var selectedAttribute = ${JSON.stringify(BROWSER_GRAB_SELECTED_ATTRIBUTE)};
  var selectedEl = null;
  var selectedValue = null;
  var previousSelectedValue = null;
  var frozenFrame = 0;
  var stopWatchingSelection = null;

  function refreshFrozenHighlight() {
    frozenFrame = 0;
    if (selectedEl && pickerFrameDom.isConnected(selectedEl)) {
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
    if (stopWatchingSelection) stopWatchingSelection();
    stopWatchingSelection = null;
    if (frozenFrame) cancelAnimationFrame(frozenFrame);
    frozenFrame = 0;
    if (selectedEl) {
      try {
        if (selectedEl.getAttribute(selectedAttribute) === selectedValue) {
          if (previousSelectedValue === null) selectedEl.removeAttribute(selectedAttribute);
          else selectedEl.setAttribute(selectedAttribute, previousSelectedValue);
        }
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
    stopWatchingSelection = pickerFrameDom.observe(selectedEl, document, scheduleFrozenHighlight);
  }
`
