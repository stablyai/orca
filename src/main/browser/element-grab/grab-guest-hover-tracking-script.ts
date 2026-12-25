export const GRAB_GUEST_HOVER_TRACKING_SCRIPT = `  var lastPointer = null;
  var hoverFrame = 0;
  var watchedHoverEl = null;
  var hoverListeners = [];

  // The outline follows a frame later; a pick or hover read hit-tests now, like the preload's trusted pointer.
  function settleHover() {
    if (navActive && currentEl && isSelectableNavEl(currentEl)) {
      updateHighlight(currentEl);
      return;
    }
    if (!lastPointer) return;
    resetDomNav();
    var boundsCache = new Map();
    updateHighlight(hitAt(lastPointer.x, lastPointer.y, boundsCache), boundsCache);
  }

  function unwatchHover() {
    pickerFrameDom.eachSafe(hoverListeners, function(entry) {
      entry[0].removeEventListener(entry[1], scheduleHover, entry[2]);
    });
    hoverListeners = [];
    watchedHoverEl = null;
  }

  // Scrolls inside a frame or shadow root do not reach the top window.
  function watchHover() {
    var el = currentEl || document.documentElement;
    if (el === watchedHoverEl) return;
    unwatchHover();
    watchedHoverEl = el;
    hoverListeners = pickerFrameDom.watchTargets(el, document).listeners;
    pickerFrameDom.eachSafe(hoverListeners, function(entry) {
      entry[0].addEventListener(entry[1], scheduleHover, entry[2]);
    });
  }

  function scheduleHover() {
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(function() {
      hoverFrame = 0;
      settleHover();
      watchHover();
    });
  }

  function onPointerMove(e) {
    lastPointer = { x: e.clientX, y: e.clientY };
    if (navActive) {
      if (navPointerAnchor) {
        var dx = e.clientX - navPointerAnchor.x;
        var dy = e.clientY - navPointerAnchor.y;
        if (dx * dx + dy * dy < NAV_POINTER_THRESHOLD_SQ) return;
      }
      resetDomNav();
    }
    scheduleHover();
  }

  function startHoverTracking() {
    window.addEventListener('mousemove', onPointerMove, true);
    watchHover();
  }

  function stopHoverTracking() {
    window.removeEventListener('mousemove', onPointerMove, true);
    unwatchHover();
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
  }
`
