export const GRAB_GUEST_WHEEL_SCROLL_SCRIPT = `  function scrollNestedWheelTarget(e, target) {
    var mode = e.deltaMode;
    var dx = e.deltaX;
    var dy = e.deltaY;
    if (!dx && !dy) return;
    var lineScale = mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    var byPage = mode === WheelEvent.DOM_DELTA_PAGE;
    var scrollableOverflow = /^(auto|scroll)$/;
    var scrollingElement = document.scrollingElement;

    // Leave wheel input unhandled when it can still scroll the document natively.
    for (var el = target; el && el !== scrollingElement; el = composedParent(el)) {
      var style = getComputedStyle(el);
      var scrollsX = dx && scrollableOverflow.test(style.overflowX) && el.scrollWidth > el.clientWidth;
      var scrollsY = dy && scrollableOverflow.test(style.overflowY) && el.scrollHeight > el.clientHeight;
      if (!scrollsX && !scrollsY) continue;
      var left = el.scrollLeft;
      var top = el.scrollTop;
      Element.prototype.scrollBy.call(el, {
        left: scrollsX ? dx * (byPage ? el.clientWidth : lineScale) : 0,
        top: scrollsY ? dy * (byPage ? el.clientHeight : lineScale) : 0,
        behavior: 'instant'
      });
      if (el.scrollLeft !== left || el.scrollTop !== top ||
          (scrollsX && style.overscrollBehaviorX !== 'auto') ||
          (scrollsY && style.overscrollBehaviorY !== 'auto')) {
        e.preventDefault();
        return;
      }
    }
  }
`
