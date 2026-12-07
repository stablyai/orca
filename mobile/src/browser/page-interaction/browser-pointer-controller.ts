import {
  beginBrowserMultiTouch,
  isBrowserZoomed,
  MAX_ZOOM,
  MIN_ZOOM,
  stepBrowserMultiTouch,
  type BrowserMultiTouchState
} from '../screencast/mobile-browser-frame-state'
import {
  panBrowserZoomWithOverflow,
  type BrowserFrameGeometry,
  type BrowserPoint,
  type BrowserZoomState
} from './browser-touch-geometry'

const TAP_SLOP = 16
const SCROLL_START_SLOP = 14
const LONG_PRESS_MS = 550
const WHEEL_INTERVAL_MS = 24
const WHEEL_MIN_DELTA = 8
const WHEEL_FLUSH_MIN_DELTA = 4
const NATIVE_WHEEL_BURST_MS = 300

export type BrowserPointerSample = BrowserPoint & { pointerId: number; now: number }
export type BrowserPointerDownInput = BrowserPointerSample & {
  pointerType: string
  button: number
  isPrimary: boolean
}
export type BrowserNativeWheelInput = BrowserPoint & {
  deltaX: number
  deltaY: number
  ctrlKey: boolean
  now: number
}

export type BrowserPointerControllerDeps = {
  getGeometry: () => BrowserFrameGeometry | null
  getZoom: () => BrowserZoomState
  isPageCovered: () => boolean
  onZoom: (next: BrowserZoomState) => void
  onClick: (point: BrowserPoint, button: 'left' | 'right') => void
  onLongPress: (point: BrowserPoint) => void
  onWheel: (point: BrowserPoint, screenDx: number, screenDy: number, gestureId: number) => void
}

export type BrowserPointerController = {
  pointerDown: (input: BrowserPointerDownInput) => boolean
  pointerMove: (input: BrowserPointerSample) => void
  pointerUp: (input: BrowserPointerSample) => void
  pointerCancel: (pointerId: number) => void
  wheel: (input: BrowserNativeWheelInput) => void
  cancel: (options?: { suppressUntilRelease?: boolean }) => void
}

const distance = (a: BrowserPoint, b: BrowserPoint): number => Math.hypot(a.x - b.x, a.y - b.y)
const negateZeroSafe = (value: number): number => (value === 0 ? 0 : -value)

/** Pure touch/pen/mouse/wheel gesture state machine for the streamed remote browser surface. */
export function createBrowserPointerController(
  deps: BrowserPointerControllerDeps
): BrowserPointerController {
  const pointers = new Map<number, BrowserPoint>()
  let start: (BrowserPoint & { at: number; longPressArmed: boolean }) | null = null
  let prev: BrowserPoint | null = null
  let rightButton: { pointerId: number; start: BrowserPoint } | null = null
  let multiTouch: BrowserMultiTouchState | null = null
  let scrolling = false
  let rightClickSent = false
  let gestureCancelled = false
  let longPressTimer: ReturnType<typeof setTimeout> | null = null
  let wheelGestureId = 0
  let wheelAcc = { x: 0, y: 0 }
  let lastWheelAt = -Infinity
  let lastNativeWheelAt = -Infinity

  const clearLongPressTimer = (): void => {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
  }
  const resetWheel = (): void => {
    wheelAcc = { x: 0, y: 0 }
    lastWheelAt = -Infinity
  }
  const flushWheel = (point: BrowserPoint, minDelta: number, now: number): void => {
    if (Math.abs(wheelAcc.x) + Math.abs(wheelAcc.y) < minDelta) {
      return
    }
    const { x, y } = wheelAcc
    wheelAcc = { x: 0, y: 0 }
    lastWheelAt = now
    deps.onWheel(point, x, y, wheelGestureId)
  }
  const queueWheel = (point: BrowserPoint, dx: number, dy: number, now: number): void => {
    wheelAcc.x += dx
    wheelAcc.y += dy
    if (now - lastWheelAt >= WHEEL_INTERVAL_MS) {
      flushWheel(point, WHEEL_MIN_DELTA, now)
    }
  }
  const activePair = (): [BrowserPoint, BrowserPoint] | null => {
    const [a, b] = pointers.values()
    return a && b ? [a, b] : null
  }
  const resetGestureState = (): void => {
    clearLongPressTimer()
    start = prev = rightButton = multiTouch = null
    scrolling = rightClickSent = false
    resetWheel()
  }
  const cancel = (options?: { suppressUntilRelease?: boolean }): void => {
    resetGestureState()
    if (options?.suppressUntilRelease && pointers.size > 0) {
      gestureCancelled = true
    } else {
      pointers.clear()
      gestureCancelled = false
    }
  }

  const pointerDown = (input: BrowserPointerDownInput): boolean => {
    if (deps.isPageCovered()) {
      return false
    }
    if (input.pointerType === 'mouse' && input.button === 2) {
      rightButton = { pointerId: input.pointerId, start: { x: input.x, y: input.y } }
      return true
    }
    if (input.pointerType === 'mouse' && input.button !== 0) {
      return false
    }
    // A new primary pointer proves any leftover entries in `pointers` lost their up/cancel events.
    if (input.isPrimary && pointers.size > 0) {
      cancel()
    }
    if (pointers.size === 0) {
      gestureCancelled = false
    }
    if (gestureCancelled) {
      return false
    }
    const point: BrowserPoint = { x: input.x, y: input.y }
    pointers.set(input.pointerId, point)

    if (pointers.size >= 2) {
      clearLongPressTimer()
      start = null
      scrolling = false
      resetWheel()
      wheelGestureId += 1
      const pair = activePair()
      multiTouch = pair
        ? beginBrowserMultiTouch(pair[0], pair[1], deps.getGeometry(), deps.getZoom())
        : null
      return true
    }

    resetGestureState()
    const longPressArmed = input.pointerType !== 'mouse'
    start = { x: input.x, y: input.y, at: input.now, longPressArmed }
    prev = point
    wheelGestureId += 1
    if (longPressArmed) {
      longPressTimer = setTimeout(() => {
        longPressTimer = null
        if (!start || gestureCancelled) {
          return
        }
        rightClickSent = true
        deps.onLongPress({ x: start.x, y: start.y })
      }, LONG_PRESS_MS)
    }
    return true
  }

  const pointerMove = (input: BrowserPointerSample): void => {
    if (gestureCancelled || rightClickSent || !pointers.has(input.pointerId)) {
      return
    }
    const point: BrowserPoint = { x: input.x, y: input.y }
    pointers.set(input.pointerId, point)
    if (pointers.size >= 2) {
      const pair = activePair()
      if (!pair) {
        return
      }
      const geometry = deps.getGeometry()
      const mt = (multiTouch ??= beginBrowserMultiTouch(pair[0], pair[1], geometry, deps.getZoom()))
      const step = stepBrowserMultiTouch(mt, pair[0], pair[1], geometry, SCROLL_START_SLOP)
      if (step.kind === 'zoom') {
        clearLongPressTimer()
        resetWheel()
        deps.onZoom(step.nextZoom)
      } else if (step.kind === 'scroll') {
        scrolling = true
        queueWheel(step.point, step.dx, step.dy, input.now)
      }
      return
    }
    const moved = start ? distance(point, start) : Infinity
    if (moved > TAP_SLOP) {
      clearLongPressTimer()
    }
    const geometry = deps.getGeometry()
    const zoom = deps.getZoom()
    const zoomed = isBrowserZoomed(zoom) && geometry !== null
    if (!scrolling && moved <= (zoomed ? TAP_SLOP : SCROLL_START_SLOP)) {
      return
    }
    const anchor = prev ?? point
    const stepDx = point.x - anchor.x
    const stepDy = point.y - anchor.y
    prev = point
    scrolling = true
    start = null
    if (zoomed) {
      const pan = panBrowserZoomWithOverflow(zoom, stepDx, stepDy, geometry, MIN_ZOOM, MAX_ZOOM)
      if (pan.changed) {
        deps.onZoom(pan.nextZoom)
      }
      if (pan.overflowX !== 0 || pan.overflowY !== 0) {
        queueWheel(point, pan.overflowX, pan.overflowY, input.now)
      }
    } else {
      queueWheel(point, stepDx, stepDy, input.now)
    }
  }

  const releasePointer = (pointerId: number, up?: BrowserPointerSample): void => {
    if (rightButton?.pointerId === pointerId) {
      const origin = rightButton.start
      rightButton = null
      if (up && !deps.isPageCovered() && distance(up, origin) <= TAP_SLOP) {
        deps.onClick({ x: up.x, y: up.y }, 'right')
      }
      return
    }
    if (!pointers.delete(pointerId)) {
      return
    }
    if (pointers.size > 0) {
      const endedPinchAt1x = multiTouch?.mode === 'pinch' && !isBrowserZoomed(deps.getZoom())
      if (up && scrolling && multiTouch?.mode === 'scroll') {
        flushWheel(multiTouch.prevMid, WHEEL_FLUSH_MIN_DELTA, up.now)
      }
      multiTouch = start = null
      if (endedPinchAt1x) {
        // Lifting the second finger after pinching back to 1x should not trigger a stray wheel scroll.
        gestureCancelled = true
        return
      }
      const [remaining] = pointers.values()
      prev = remaining ? { ...remaining } : null
      return
    }
    const wasCancelled = gestureCancelled
    const wasRightClick = rightClickSent
    const wasScrolling = scrolling
    const tapStart = start
    if (up && !wasCancelled && wasScrolling) {
      flushWheel({ x: up.x, y: up.y }, WHEEL_FLUSH_MIN_DELTA, up.now)
    }
    resetGestureState()
    gestureCancelled = false
    if (
      up &&
      !wasCancelled &&
      !wasRightClick &&
      !wasScrolling &&
      tapStart &&
      distance(up, tapStart) <= TAP_SLOP &&
      (!tapStart.longPressArmed || up.now - tapStart.at < LONG_PRESS_MS)
    ) {
      deps.onClick({ x: up.x, y: up.y }, 'left')
    }
  }

  const wheel = (input: BrowserNativeWheelInput): void => {
    if (deps.isPageCovered() || input.ctrlKey || (input.deltaX === 0 && input.deltaY === 0)) {
      return
    }
    if (input.now - lastNativeWheelAt > NATIVE_WHEEL_BURST_MS) {
      wheelGestureId += 1
    }
    lastNativeWheelAt = input.now
    // Native wheel deltas already use scroll sign; negate so browserWheelDeltaFromScreen preserves direction.
    deps.onWheel(
      { x: input.x, y: input.y },
      negateZeroSafe(input.deltaX),
      negateZeroSafe(input.deltaY),
      wheelGestureId
    )
  }

  return {
    pointerDown,
    pointerMove,
    pointerUp: (input) => releasePointer(input.pointerId, input),
    pointerCancel: (pointerId) => releasePointer(pointerId),
    wheel,
    cancel
  }
}
