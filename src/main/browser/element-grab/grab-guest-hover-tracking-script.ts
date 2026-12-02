export const GRAB_GUEST_HOVER_TRACKING_SCRIPT = `  var lastPointer = null;
  var hoverFrame = 0;
  var hoverShadowRoots = [];

  // The outline follows a frame later; a pick or hover read hit-tests now, like the preload's trusted pointer.
  function settleHover() {
    if (lastPointer) updateHighlight(hitAt(lastPointer.x, lastPointer.y));
  }

  function setHoverShadowRoots(roots) {
    hoverShadowRoots.forEach(function(root) {
      if (!roots.includes(root)) root.removeEventListener('scroll', scheduleHover, true);
    });
    roots.forEach(function(root) {
      if (!hoverShadowRoots.includes(root)) root.addEventListener('scroll', scheduleHover, true);
    });
    hoverShadowRoots = roots;
  }

  function scheduleHover() {
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(function() {
      hoverFrame = 0;
      settleHover();
      setHoverShadowRoots(shadowRootsAbove(currentEl));
    });
  }

  function onPointerMove(e) {
    lastPointer = { x: e.clientX, y: e.clientY };
    scheduleHover();
  }

  function startHoverTracking() {
    window.addEventListener('mousemove', onPointerMove, true);
    window.addEventListener('scroll', scheduleHover, true);
  }

  function stopHoverTracking() {
    window.removeEventListener('mousemove', onPointerMove, true);
    window.removeEventListener('scroll', scheduleHover, true);
    setHoverShadowRoots([]);
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
  }
`
