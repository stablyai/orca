import {
  HISTORY_SWIPE_GESTURE_CHANNEL,
  HISTORY_SWIPE_LOCK_CHANNEL,
  HISTORY_SWIPE_WHEEL_CHANNEL,
  type HistorySwipeWheel
} from '../../shared/history-swipe/history-swipe-gesture'

type HistorySwipeIpc = {
  on: (channel: string, listener: (payload: unknown) => void) => void
  send: (channel: string, wheel: HistorySwipeWheel) => void
}

function canScrollToward(target: Element, deltaX: number, style: CSSStyleDeclaration): boolean {
  const range = target.scrollWidth - target.clientWidth
  if (range <= 1) {
    return false
  }
  const scrollLeft = target.scrollLeft
  // Why: RTL and LTR row-reverse use negative scrollLeft (-range..0); sign disambiguates off-origin.
  const isRowReverseFlex =
    (style.display === 'flex' || style.display === 'inline-flex') &&
    style.flexDirection === 'row-reverse'
  const negativeOrigin =
    Math.abs(scrollLeft) > 1 ? scrollLeft < 0 : (style.direction === 'rtl') !== isRowReverseFlex
  const fromLeft = negativeOrigin ? scrollLeft + range : scrollLeft
  if (deltaX < 0) {
    return fromLeft > 1
  }
  return deltaX > 0 && fromLeft < range - 1
}

const HIDDEN_OVERFLOW = /^(hidden|clip)$/
const SCROLLABLE_OVERFLOW = /^(auto|scroll|overlay)$/
const HISTORY_SWIPE_IGNORE_ATTR = 'data-orca-history-swipe-ignore'

function effectiveViewportOverflow(
  target: Element,
  style: CSSStyleDeclaration,
  axis: 'overflowX' | 'overflowY'
): string {
  const value = style[axis]
  if (
    (value === 'visible' || value === '') &&
    target === document.documentElement &&
    document.body
  ) {
    return getComputedStyle(document.body)[axis]
  }
  return value
}

function bodyPropagatesToViewport(): boolean {
  const html = document.documentElement
  if (!html || !document.body || document.scrollingElement !== html) {
    return false
  }
  const style = getComputedStyle(html)
  return style.overflowX === 'visible' && style.overflowY === 'visible'
}

function isHistorySwipeIgnored(path: EventTarget[]): boolean {
  for (const target of path) {
    if (
      target instanceof Element &&
      target.hasAttribute(HISTORY_SWIPE_IGNORE_ATTR) &&
      target.getAttribute(HISTORY_SWIPE_IGNORE_ATTR) !== 'false'
    ) {
      return true
    }
  }
  return false
}

function ownsHorizontalScroll(path: EventTarget[], deltaX: number): boolean {
  for (const target of path) {
    if (!(target instanceof Element)) {
      continue
    }
    const style = getComputedStyle(target)
    const isViewport = target === document.scrollingElement
    const overflowX = isViewport
      ? effectiveViewportOverflow(target, style, 'overflowX')
      : style.overflowX
    const scroller =
      target instanceof HTMLInputElement ||
      (isViewport ? !HIDDEN_OVERFLOW.test(overflowX) : SCROLLABLE_OVERFLOW.test(overflowX))
    if (scroller && canScrollToward(target, deltaX, style)) {
      return true
    }
  }
  return false
}

function isVerticalScroller(target: EventTarget): target is HTMLElement {
  if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) {
    return false
  }
  if (target === document.body && bodyPropagatesToViewport()) {
    return false
  }
  const style = getComputedStyle(target)
  const isViewport = target === document.scrollingElement
  const overflowY = isViewport
    ? effectiveViewportOverflow(target, style, 'overflowY')
    : style.overflowY
  return isViewport ? !HIDDEN_OVERFLOW.test(overflowY) : SCROLLABLE_OVERFLOW.test(overflowY)
}

type Frozen = {
  overflowElement: HTMLElement
  gutterElement: HTMLElement
  overflowY: string
  overflowYPriority: string
  scrollbarGutter: string
  scrollbarGutterPriority: string
  nextScrollbarGutter: string | null
}

/** Reports wheel samples of the native gesture main is tracking for this frame (macOS only). */
export function installHistorySwipeWheel(ipc: HistorySwipeIpc): void {
  let activeId: number | null = null
  let lastPath: EventTarget[] = []
  let frozen: Frozen[] | null = null

  // Why: leave a property alone if the page changed it during the lock (e.g. a modal locking scroll).
  const stillOurs = (style: CSSStyleDeclaration, name: string, value: string | null): boolean =>
    value !== null &&
    style.getPropertyValue(name) === value &&
    style.getPropertyPriority(name) === 'important'

  const unfreeze = (): void => {
    for (const entry of frozen ?? []) {
      if (stillOurs(entry.overflowElement.style, 'overflow-y', 'hidden')) {
        entry.overflowElement.style.setProperty(
          'overflow-y',
          entry.overflowY,
          entry.overflowYPriority
        )
      }
      if (stillOurs(entry.gutterElement.style, 'scrollbar-gutter', entry.nextScrollbarGutter)) {
        entry.gutterElement.style.setProperty(
          'scrollbar-gutter',
          entry.scrollbarGutter,
          entry.scrollbarGutterPriority
        )
      }
    }
    frozen = null
    lastPath = []
  }

  ipc.on(HISTORY_SWIPE_GESTURE_CHANNEL, (gestureId) => {
    unfreeze()
    activeId = typeof gestureId === 'number' && Number.isSafeInteger(gestureId) ? gestureId : null
  })

  ipc.on(HISTORY_SWIPE_LOCK_CHANNEL, (gestureId) => {
    if (gestureId !== activeId || frozen) {
      return
    }
    const lockBodyForViewport = bodyPropagatesToViewport()
    // Why: Chromium makes only a gesture's first wheel event cancelable, so preventDefault cannot stop a latched scroll.
    frozen = lastPath.filter(isVerticalScroller).map((element) => {
      // Why: locking <html> breaks body-to-viewport overflow propagation and drops scrollY.
      const overflowElement =
        lockBodyForViewport && element === document.scrollingElement && document.body
          ? document.body
          : element
      // Why: viewport scrollbar-gutter comes from :root, including quirks mode where scrollingElement is body.
      const gutterElement =
        element === document.scrollingElement && document.documentElement instanceof HTMLElement
          ? document.documentElement
          : element
      const style = getComputedStyle(gutterElement)
      return {
        overflowElement,
        gutterElement,
        overflowY: overflowElement.style.getPropertyValue('overflow-y'),
        overflowYPriority: overflowElement.style.getPropertyPriority('overflow-y'),
        scrollbarGutter: gutterElement.style.getPropertyValue('scrollbar-gutter'),
        scrollbarGutterPriority: gutterElement.style.getPropertyPriority('scrollbar-gutter'),
        // Why: reserve classic scrollbar space so hiding overflow-y doesn't shift layout.
        nextScrollbarGutter: style.scrollbarGutter === 'auto' ? 'stable' : null
      }
    })
    for (const entry of frozen) {
      entry.overflowElement.style.setProperty('overflow-y', 'hidden', 'important')
      if (entry.nextScrollbarGutter !== null) {
        entry.gutterElement.style.setProperty('scrollbar-gutter', 'stable', 'important')
        entry.nextScrollbarGutter =
          entry.gutterElement.style.getPropertyValue('scrollbar-gutter') || null
      }
    }
  })

  window.addEventListener('blur', unfreeze)
  window.addEventListener('pagehide', unfreeze)
  window.addEventListener(
    'wheel',
    (event) => {
      const gestureId = activeId
      if (gestureId === null || !event.isTrusted) {
        return
      }
      const { deltaX, deltaY } = event
      const nonSwipeWheel =
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL
      let blocked = false
      if (frozen) {
        if (nonSwipeWheel) {
          return
        }
        // Why: JS-driven scrollers (xterm, virtual lists) never see wheel input under a locked swipe.
        event.stopImmediatePropagation()
      } else {
        lastPath = event.composedPath()
        blocked =
          nonSwipeWheel ||
          isHistorySwipeIgnored(lastPath) ||
          (deltaX !== 0 && ownsHorizontalScroll(lastPath, deltaX))
      }
      // Why: a microtask runs between native listeners; a task sees page cancellation and keeps sample order.
      setTimeout(() => {
        if (activeId === gestureId) {
          ipc.send(HISTORY_SWIPE_WHEEL_CHANNEL, {
            gestureId,
            deltaX,
            deltaY,
            blocked: blocked || event.defaultPrevented
          })
        }
      })
    },
    { passive: true, capture: true }
  )
}
