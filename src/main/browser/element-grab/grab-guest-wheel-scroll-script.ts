const SHIFT_WHEEL_SWAPS_AXES = process.platform === 'linux' || process.platform === 'win32'

export const GRAB_GUEST_WHEEL_SCROLL_SCRIPT = `  // Chromium applies a visible root's body overflow to the viewport itself.
  function viewportStyleSource(doc) {
    var root = doc.documentElement;
    var rootStyle = getComputedStyle(root);
    return doc.body && rootStyle.overflow === 'visible' && rootStyle.contain === 'none' &&
      getComputedStyle(doc.body).contain === 'none' ? doc.body : root;
  }

  var TRANSFORM_PROPERTIES = ['transform', 'translate', 'scale', 'rotate', 'perspective', 'offsetPath'];

  // The viewport contains top-layer boxes, whatever their ancestors are.
  var TOP_LAYER = ':modal, :popover-open, :fullscreen';
  // Chromium ignores overscroll-behavior on these, even with overflow set.
  var UNCONTAINED_ELEMENT = /^(svg|fieldset|img|input|video|canvas|audio|object|embed|iframe)$/;

  function containsOutOfFlow(style, position) {
    if (position === 'top-layer') return false;
    if (position === 'absolute' && style.position !== 'static') return true;
    if (style.filter !== 'none' || style.backdropFilter !== 'none') return true;
    if (style.display === 'inline') return false;
    return TRANSFORM_PROPERTIES.some(function(property) { return style[property] !== 'none'; }) ||
      style.transformStyle === 'preserve-3d' ||
      /(^|, )(transform|translate|scale|rotate|perspective|offset-path|filter|backdrop-filter|contain)(,|$)/.test(style.willChange) ||
      /paint|layout|strict|content/.test(style.contain) ||
      style.contentVisibility !== 'visible';
  }

  // Wheel distance a snap point absorbed or added, so a gesture travels as far as its deltas.
  var snapCarry = null;

  function scrollByWheel(e, scroller, dx, dy) {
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
    e.preventDefault();
    // A page library can merge our listener into the page's passive one; the document then scrolls, so the panel must not.
    if (!e.defaultPrevented) {
      moves('scrollTo', left, top);
      return true;
    }
    // Distance past the end is spent, not carried into rows appended there.
    var rangeX = scroller.scrollWidth - scroller.clientWidth;
    var rangeY = scroller.scrollHeight - scroller.clientHeight;
    snapCarry = {
      scroller: scroller,
      left: scroller.scrollLeft,
      top: scroller.scrollTop,
      x: Math.max(-rangeX, Math.min(rangeX, x)) - scroller.scrollLeft,
      y: Math.max(-rangeY, Math.min(rangeY, y)) - scroller.scrollTop,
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
    var overflowlessDisplay = /^(inline-)?table$|^table-(row|column|header|footer)/;
    var scrollingElement = document.scrollingElement;
    // A hit on a frame's bare page background resolves to the frame element.
    var framed = pickerFrameDom.childDocument(target);
    var start = framed ? framed.body || framed.documentElement : target;
    var frames = pickerFrameDom.framesTo(pickerFrameDom.ownerDocument(start), document) || [];

    // Position of the out-of-flow box being left; native scrolling skips to its containing block.
    var escaping = '';

    // Leave wheel input unhandled when it can still scroll the document natively.
    for (
      var el = start;
      el && el !== scrollingElement && el !== document.documentElement;
      el = composedParent(el) || frames.shift()
    ) {
      var doc = pickerFrameDom.ownerDocument(el);
      var isFrameViewport = frames.length > 0 && el === doc.documentElement;
      var boundary = getComputedStyle(el);
      if (boundary.display === 'contents') continue;
      if (escaping && !isFrameViewport && !containsOutOfFlow(boundary, escaping)) {
        if (el.matches(TOP_LAYER)) escaping = 'top-layer';
        continue;
      }
      escaping = '';
      if (!isFrameViewport && /^(fixed|absolute)$/.test(boundary.position)) {
        escaping = el.matches(TOP_LAYER) ? 'top-layer' : boundary.position;
      }
      if (el === doc.body && viewportStyleSource(doc) === el) continue;
      if (isFrameViewport && /^(no|off|noscroll)$/i.test(frames[0].getAttribute('scrolling'))) continue;
      var scroller = isFrameViewport ? doc.scrollingElement || el : el;
      var style = isFrameViewport ? getComputedStyle(viewportStyleSource(doc)) : boundary;
      var overflowX = dx !== 0 && (isFrameViewport || scrollContainerOverflow.test(style.overflowX));
      var overflowY = dy !== 0 && (isFrameViewport || scrollContainerOverflow.test(style.overflowY));
      if (!isFrameViewport && overflowlessDisplay.test(boundary.display)) continue;
      if (!overflowX && !overflowY) continue;
      var width = overflowX ? scroller.clientWidth : 0;
      var height = overflowY ? scroller.clientHeight : 0;
      var scrollsX = width > 0 && !lockedOverflow.test(style.overflowX) && scroller.scrollWidth > width;
      var scrollsY = height > 0 && !lockedOverflow.test(style.overflowY) && scroller.scrollHeight > height;
      // Containment applies at the scroll boundary even if the box has no scroll range.
      var handled = !UNCONTAINED_ELEMENT.test(el.localName) &&
        ((width > 0 && boundary.overscrollBehaviorX !== 'auto') ||
          (height > 0 && boundary.overscrollBehaviorY !== 'auto'));
      if (scrollsX || scrollsY) {
        handled = scrollByWheel(
          e,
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
