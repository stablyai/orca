const SHIFT_WHEEL_SWAPS_AXES = process.platform === 'linux' || process.platform === 'win32'

export const GRAB_GUEST_WHEEL_SCROLL_SCRIPT = `  function scrollNestedWheelTarget(e, target) {
    var mode = e.deltaMode;
    var dx = e.deltaX;
    var dy = e.deltaY;
    // Chromium remaps vertical Shift-wheel after dispatching the DOM event on Windows and Linux.
    if (${SHIFT_WHEEL_SWAPS_AXES} && e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    if (!dx && !dy) return;
    var lineScale = mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    var byPage = mode === WheelEvent.DOM_DELTA_PAGE;
    var scrollContainerOverflow = /^(auto|scroll|hidden)$/;
    var scrollingElement = document.scrollingElement;

    // Leave wheel input unhandled when it can still scroll the document natively.
    for (var el = target; el && el !== scrollingElement; el = composedParent(el)) {
      var style = getComputedStyle(el);
      var overflowX = dx !== 0 && scrollContainerOverflow.test(style.overflowX);
      var overflowY = dy !== 0 && scrollContainerOverflow.test(style.overflowY);
      if (!overflowX && !overflowY) continue;
      if (el === document.body && style.contain === 'none') {
        // In this case Chromium applies body overflow to the viewport itself.
        var rootStyle = getComputedStyle(document.documentElement);
        if (rootStyle.overflow === 'visible' && rootStyle.contain === 'none') return;
      }
      var width = overflowX ? el.clientWidth : 0;
      var height = overflowY ? el.clientHeight : 0;
      var scrollsX = width > 0 && style.overflowX !== 'hidden' && el.scrollWidth > width;
      var scrollsY = height > 0 && style.overflowY !== 'hidden' && el.scrollHeight > height;
      // Containment applies at the scroll boundary even if the box has no scroll range.
      var handled = (width > 0 && style.overscrollBehaviorX !== 'auto') ||
        (height > 0 && style.overscrollBehaviorY !== 'auto');
      if (scrollsX || scrollsY) {
        var left = el.scrollLeft;
        var top = el.scrollTop;
        Element.prototype.scrollBy.call(el, {
          left: scrollsX ? dx * (byPage ? width : lineScale) : 0,
          top: scrollsY ? dy * (byPage ? height : lineScale) : 0,
          behavior: 'instant'
        });
        handled = handled || el.scrollLeft !== left || el.scrollTop !== top;
      }
      if (handled) {
        e.preventDefault();
        return;
      }
    }
  }
`
