const SHIFT_WHEEL_SWAPS_AXES = process.platform === 'linux' || process.platform === 'win32'

export const GRAB_GUEST_WHEEL_SCROLL_SCRIPT = `  // Chromium applies a visible root's body overflow to the viewport itself.
  function viewportStyleSource(doc) {
    var root = doc.documentElement;
    var rootStyle = getComputedStyle(root);
    return doc.body && rootStyle.overflow === 'visible' && rootStyle.contain === 'none' &&
      getComputedStyle(doc.body).contain === 'none' ? doc.body : root;
  }

  // Wheel distance a snap point absorbed or added, so a gesture travels as far as its deltas.
  var snapCarry = null;

  function scrollByWheel(scroller, dx, dy) {
    var left = scroller.scrollLeft;
    var top = scroller.scrollTop;
    var carry = snapCarry;
    if (!carry || carry.scroller !== scroller || carry.left !== left || carry.top !== top ||
      carry.dx * dx < 0 || carry.dy * dy < 0) {
      carry = { x: 0, y: 0, dx: 0, dy: 0 };
    }
    var x = left + carry.x + dx;
    var y = top + carry.y + dy;
    function moves(method, toX, toY) {
      Element.prototype[method].call(scroller, { left: toX, top: toY, behavior: 'instant' });
      return scroller.scrollLeft !== left || scroller.scrollTop !== top;
    }
    // scrollTo rests on the nearest snap point; scrollBy always takes the next one, so it only tells whether one is left.
    if (!moves('scrollTo', x, y)) {
      if (!moves('scrollBy', dx, dy)) return false;
      moves('scrollTo', left, top);
    }
    snapCarry = {
      scroller: scroller,
      left: scroller.scrollLeft,
      top: scroller.scrollTop,
      x: x - scroller.scrollLeft,
      y: y - scroller.scrollTop,
      dx: dx || carry.dx,
      dy: dy || carry.dy
    };
    return true;
  }

  function scrollNestedWheelTarget(e, target) {
    var mode = e.deltaMode;
    var dx = e.deltaX;
    var dy = e.deltaY;
    // Chromium remaps vertical Shift-wheel after dispatching the DOM event on Windows and Linux.
    if (${SHIFT_WHEEL_SWAPS_AXES} && e.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    // Trackpad drift must not let a cross-axis scroller take the gesture.
    if (Math.abs(dy) >= 2 * Math.abs(dx)) dx = 0;
    else if (Math.abs(dx) >= 2 * Math.abs(dy)) dy = 0;
    if (!target || (!dx && !dy)) return;
    var lineScale = mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    var byPage = mode === WheelEvent.DOM_DELTA_PAGE;
    var scrollContainerOverflow = /^(auto|scroll|hidden)$/;
    var lockedOverflow = /^(hidden|clip)$/;
    var scrollingElement = document.scrollingElement;
    // A hit on a frame's bare page background resolves to the frame element.
    var framed = pickerFrameDom.childDocument(target);
    var start = framed ? framed.body || framed.documentElement : target;
    var frames = pickerFrameDom.framesTo(pickerFrameDom.ownerDocument(start), document) || [];

    // Leave wheel input unhandled when it can still scroll the document natively.
    for (var el = start; el && el !== scrollingElement; el = composedParent(el) || frames.shift()) {
      var doc = pickerFrameDom.ownerDocument(el);
      if (el === doc.body && viewportStyleSource(doc) === el) continue;
      var isFrameViewport = frames.length > 0 && el === doc.documentElement;
      if (isFrameViewport && /^(no|off|noscroll)$/i.test(frames[0].getAttribute('scrolling'))) continue;
      var scroller = isFrameViewport ? doc.scrollingElement || el : el;
      var boundary = getComputedStyle(el);
      var style = isFrameViewport ? getComputedStyle(viewportStyleSource(doc)) : boundary;
      var overflowX = dx !== 0 && (isFrameViewport || scrollContainerOverflow.test(style.overflowX));
      var overflowY = dy !== 0 && (isFrameViewport || scrollContainerOverflow.test(style.overflowY));
      if (!overflowX && !overflowY) continue;
      var width = overflowX ? scroller.clientWidth : 0;
      var height = overflowY ? scroller.clientHeight : 0;
      var scrollsX = width > 0 && !lockedOverflow.test(style.overflowX) && scroller.scrollWidth > width;
      var scrollsY = height > 0 && !lockedOverflow.test(style.overflowY) && scroller.scrollHeight > height;
      // Containment applies at the scroll boundary even if the box has no scroll range.
      var handled = (width > 0 && boundary.overscrollBehaviorX !== 'auto') ||
        (height > 0 && boundary.overscrollBehaviorY !== 'auto');
      if (scrollsX || scrollsY) {
        handled = scrollByWheel(
          scroller,
          scrollsX ? dx * (byPage ? width : lineScale) : 0,
          scrollsY ? dy * (byPage ? height : lineScale) : 0
        ) || handled;
      }
      if (handled) {
        e.preventDefault();
        return;
      }
    }
  }
`
