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

function canScrollToward(target: Element, deltaX: number, rtl: boolean): boolean {
  const range = target.scrollWidth - target.clientWidth
  // Why: RTL scrollLeft runs from -range (left edge) to 0.
  const fromLeft = rtl ? target.scrollLeft + range : target.scrollLeft
  if (deltaX < 0) {
    return fromLeft > 0
  }
  return deltaX > 0 && fromLeft < range - 1
}

const HIDDEN_OVERFLOW = /^(hidden|clip)$/
const SCROLLABLE_OVERFLOW = /^(auto|scroll|overlay)$/

/** Whether something under the pointer takes this horizontal sample as its own scroll. */
function ownsHorizontalScroll(event: WheelEvent): boolean {
  for (const target of event.composedPath()) {
    if (!(target instanceof Element)) {
      continue
    }
    const style = getComputedStyle(target)
    const scroller =
      target === document.scrollingElement
        ? !HIDDEN_OVERFLOW.test(style.overflowX)
        : SCROLLABLE_OVERFLOW.test(style.overflowX)
    if (scroller && canScrollToward(target, event.deltaX, style.direction === 'rtl')) {
      return true
    }
  }
  return false
}

function isVerticalScroller(target: EventTarget): target is HTMLElement {
  if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) {
    return false
  }
  const overflowY = getComputedStyle(target).overflowY
  return target === document.scrollingElement
    ? !HIDDEN_OVERFLOW.test(overflowY)
    : SCROLLABLE_OVERFLOW.test(overflowY)
}

function classicScrollbarWidth(element: HTMLElement, style: CSSStyleDeclaration): number {
  const borderX =
    (Number.parseFloat(style.borderLeftWidth) || 0) +
    (Number.parseFloat(style.borderRightWidth) || 0)
  const boxGap = element.offsetWidth - element.clientWidth - borderX
  if (boxGap > 0) {
    return boxGap
  }
  if (
    element === document.scrollingElement &&
    element.clientWidth > 0 &&
    window.innerWidth > element.clientWidth
  ) {
    const viewportGap = window.innerWidth - element.clientWidth
    if (viewportGap <= 32) {
      return viewportGap
    }
  }
  return 0
}

type Frozen = {
  element: HTMLElement
  overflowY: string
  overflowYPriority: string
  paddingRight: string
  paddingRightPriority: string
  nextPaddingRight: string | null
}

/** Reports wheel samples of the native gesture main is tracking for this frame (macOS only). */
export function installHistorySwipeWheel(ipc: HistorySwipeIpc): void {
  let activeId: number | null = null
  let lastPath: EventTarget[] = []
  // Non-null while a swipe is locked: scrollers under the pointer stop moving until it settles.
  let frozen: Frozen[] | null = null
  // Why: leave a property alone if the page changed it during the lock (e.g. a modal locking scroll).
  const stillOurs = (style: CSSStyleDeclaration, name: string, value: string | null): boolean =>
    style.getPropertyValue(name) === value && style.getPropertyPriority(name) === 'important'
  const unfreeze = (): void => {
    for (const entry of frozen ?? []) {
      if (stillOurs(entry.element.style, 'overflow-y', 'hidden')) {
        entry.element.style.setProperty('overflow-y', entry.overflowY, entry.overflowYPriority)
      }
      if (stillOurs(entry.element.style, 'padding-right', entry.nextPaddingRight)) {
        entry.element.style.setProperty(
          'padding-right',
          entry.paddingRight,
          entry.paddingRightPriority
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
    // Why: Chromium makes only a gesture's first wheel event cancelable, so preventDefault cannot stop a latched scroll.
    frozen = lastPath.filter(isVerticalScroller).map((element) => {
      const style = getComputedStyle(element)
      const scrollbarWidth = classicScrollbarWidth(element, style)
      const currentPaddingRight = Number.parseFloat(style.paddingRight) || 0
      return {
        element,
        overflowY: element.style.getPropertyValue('overflow-y'),
        overflowYPriority: element.style.getPropertyPriority('overflow-y'),
        paddingRight: element.style.getPropertyValue('padding-right'),
        paddingRightPriority: element.style.getPropertyPriority('padding-right'),
        // Why: compensate classic scrollbars so hiding overflow-y doesn't shift page width.
        nextPaddingRight: scrollbarWidth > 0 ? `${currentPaddingRight + scrollbarWidth}px` : null
      }
    })
    for (const entry of frozen) {
      entry.element.style.setProperty('overflow-y', 'hidden', 'important')
      if (entry.nextPaddingRight !== null) {
        entry.element.style.setProperty('padding-right', entry.nextPaddingRight, 'important')
      }
    }
  })
  window.addEventListener('blur', unfreeze)
  window.addEventListener(
    'wheel',
    (event) => {
      const gestureId = activeId
      if (gestureId === null || !event.isTrusted) {
        return
      }
      const { deltaX, deltaY } = event
      if (frozen) {
        // Why: JS-driven scrollers (xterm, virtual lists) never see wheel input under a locked swipe; skip DOM walks.
        event.stopPropagation()
        ipc.send(HISTORY_SWIPE_WHEEL_CHANNEL, {
          gestureId,
          deltaX,
          deltaY,
          blocked: false
        })
        return
      }
      lastPath = event.composedPath()
      const blocked =
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
        ownsHorizontalScroll(event)
      // Wait for page listeners in the same dispatch turn to cancel the event, with zero timer lag.
      queueMicrotask(() => {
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
