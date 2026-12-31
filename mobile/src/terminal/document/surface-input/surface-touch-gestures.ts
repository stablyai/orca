import { getCellHeight, getTotalScale } from '../viewport/cell-metrics'
import type { TerminalDocumentScope } from '../document-scope'
import { cancelDocumentFrame, scheduleDocumentFrame } from '../document-frame-registry'
import { touchesInRoot } from '../document-host-seams'
import { panDesktopRows } from '../viewport/desktop-grid-pan'
import { clampPan } from '../viewport/fit-scale'
import { notify } from '../host-bridge/host-notify'
import { attachSurfaceMouseClickDragHandler } from './mouse-click-drag'
import { routeScrollLines, shouldRouteScrollToTerminalInput } from './mouse-input-encoding'
import {
  endPageSwipe,
  forwardSwipe,
  startTouchSwipe,
  type TerminalTouchSwipeState
} from './surface-sidebar-swipe'
import {
  applyNormalBufferScrollDelta,
  enqueueNormalBufferScrollDelta,
  resetSmoothScrollOffset
} from '../viewport/normal-buffer-smooth-scroll'
import { dispatcherShouldBlockSurface } from './tap-dispatch'
import { applyTextScale } from '../viewport/text-scaling'
import {
  MAX_TERMINAL_TEXT_SCALE,
  MIN_TERMINAL_TEXT_SCALE,
  pinchedTerminalTextScale
} from '../../preferences/terminal-text-scales'
import { scheduleKeyboardAvoidanceMetrics } from '../viewport/keyboard-avoidance-metrics'
import { updateTransform } from '../viewport/viewport-transform'
import { viewportPoint } from '../viewport/viewport-cell'
import { attachSurfaceWheelHandler } from './wheel-scroll'
import { stopSurfaceTouchGestures } from './surface-touch-gesture-stop'

const RELEASE_VELOCITY_MAX_AGE_MS = 100
// Text moves by whole rows, so a fling slower than a row this often reads as a stutter: it ends there.
const SLOWEST_FLING_ROW_MS = 60

type TerminalGestureSurface = HTMLElement & { __orcaSurfaceHandlersAttached?: boolean }

export type TerminalTouchState = {
  active: boolean
  lastX: number
  lastY: number
  lastTime: number
  velY: number
  accumDelta: number
  momentumId: number | null
  isPinching: boolean
  pinchDist: number
  pinchScale: number
  pinchSurfX: number
  pinchSurfY: number
} & TerminalTouchSwipeState

export function updateTouchVelocity(scope: TerminalDocumentScope, deltaY: number, dt: number) {
  if (dt <= 0) {
    return
  }
  const instantVelocity = deltaY / dt
  if (!Number.isFinite(instantVelocity)) {
    return
  }
  // Smooth uneven WebView event cadence so momentum does not inherit a one-frame spike or pause.
  scope.touchGesture.velY =
    scope.touchGesture.velY === 0
      ? instantVelocity
      : scope.touchGesture.velY * 0.55 + instantVelocity * 0.45
}

function getDistance(a: Touch, b: Touch) {
  const dx = a.clientX - b.clientX,
    dy = a.clientY - b.clientY
  return Math.sqrt(dx * dx + dy * dy)
}

function pinchMidpoint(scope: TerminalDocumentScope, a: Touch, b: Touch) {
  return viewportPoint(scope, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
}

export function attachSurfaceEventHandlers(
  scope: TerminalDocumentScope,
  targetSurface: TerminalGestureSurface
) {
  if (!targetSurface || targetSurface.__orcaSurfaceHandlersAttached) {
    return
  }
  targetSurface.__orcaSurfaceHandlersAttached = true
  // Each hidden replay replacement needs handlers; wiring only the first surface breaks scrolling after tab switches.
  targetSurface.addEventListener(
    'mousedown',
    function (e) {
      e.preventDefault()
      e.stopPropagation()
    },
    true
  )
  targetSurface.addEventListener(
    'click',
    function (e) {
      e.preventDefault()
      e.stopPropagation()
    },
    true
  )

  attachSurfaceWheelHandler(scope, targetSurface)
  attachSurfaceMouseClickDragHandler(scope, targetSurface)

  let lastInputLines = 0
  targetSurface.addEventListener(
    'touchstart',
    function (e) {
      if (targetSurface !== scope.surface) {
        return
      }
      endPageSwipe(scope, 'cancel')
      if (dispatcherShouldBlockSurface(scope)) {
        return
      }
      lastInputLines = 0
      notify(scope, { type: 'terminal-interaction' })
      if (scope.touchGesture.momentumId) {
        cancelDocumentFrame(scope, scope.touchGesture.momentumId)
        scope.touchGesture.momentumId = null
        // A touch that stopped momentum must not also fire a tap.
        scope.tapCandidate = null
      }
      const touches = touchesInRoot(scope.root, e.touches)
      if (touches.length === 2) {
        stopSurfaceTouchGestures(scope)
        resetSmoothScrollOffset(scope)
        scope.touchGesture.isPinching = true
        scope.touchGesture.pinchDist = getDistance(touches[0], touches[1])
        scope.touchGesture.pinchScale = scope.userScale
        const mid = pinchMidpoint(scope, touches[0], touches[1])
        const total = getTotalScale(scope)
        scope.touchGesture.pinchSurfX = (mid.x - scope.panX) / total
        scope.touchGesture.pinchSurfY = (mid.y - scope.panY) / total
      } else if (touches.length === 1) {
        // Clear leftover sub-row remainder from earlier scrolls so micro-jitter on a fresh tap does not cancel it.
        resetSmoothScrollOffset(scope)
        scope.touchGesture.isPinching = false
        scope.touchGesture.lastX = touches[0].clientX
        scope.touchGesture.lastY = touches[0].clientY
        scope.touchGesture.lastTime = Date.now()
        scope.touchGesture.velY = 0
        scope.touchGesture.accumDelta = 0
      }
      startTouchSwipe(scope, touches, e.timeStamp)
      scope.touchGesture.active = touches.length > 0
    },
    { capture: true, passive: true }
  )

  targetSurface.addEventListener(
    'touchmove',
    function (e) {
      if (
        targetSurface !== scope.surface ||
        scope.touchDispatch.mode === 'select-drag' ||
        !scope.term
      ) {
        return
      }
      // Claim inactive and interrupted moves too, or xterm's own touch scroller moves the buffer.
      e.preventDefault()
      e.stopPropagation()
      const touches = touchesInRoot(scope.root, e.touches)
      if (forwardSwipe(scope, touches, e.timeStamp)) {
        return
      }
      if (!scope.interactionActive || !scope.touchGesture.active) {
        return
      }

      if (touches.length === 2) {
        scope.touchGesture.isPinching = true
        const dist = getDistance(touches[0], touches[1])
        const mid = pinchMidpoint(scope, touches[0], touches[1])

        const ratio = dist / scope.touchGesture.pinchDist
        // Clamp apparent text size to presets while userScale adds transient CSS pinch zoom.
        const loScale = MIN_TERMINAL_TEXT_SCALE / scope.currentTextScale
        const hiScale = MAX_TERMINAL_TEXT_SCALE / scope.currentTextScale
        scope.userScale = Math.max(
          loScale,
          Math.min(hiScale, scope.touchGesture.pinchScale * ratio)
        )
        const total = getTotalScale(scope)
        scope.panX = mid.x - scope.touchGesture.pinchSurfX * total
        scope.panY = mid.y - scope.touchGesture.pinchSurfY * total
        clampPan(scope)
        updateTransform(scope)
      } else if (touches.length === 1 && !scope.touchGesture.isPinching) {
        const x = touches[0].clientX,
          y = touches[0].clientY
        const now = Date.now(),
          dt = now - scope.touchGesture.lastTime

        // Pan horizontally only on overflow; vertical gestures always drive buffer scroll to keep scrollback reachable.
        if (
          scope.term.element &&
          scope.term.element.scrollWidth * getTotalScale(scope) > scope.viewportRect().width + 1
        ) {
          scope.panX += x - scope.touchGesture.lastX
          clampPan(scope)
          updateTransform(scope)
        }

        const moved = scope.touchGesture.lastY - y
        scope.touchGesture.lastTime = now
        // A sub-row correction can stop queued reports before it produces a report of its own.
        const brake = lastInputLines * moved < 0
        if (brake) {
          lastInputLines = 0
          notify(scope, { type: 'terminal-interaction' })
        }
        const reversed = brake || scope.touchGesture.velY * moved < 0
        const deltaY = panDesktopRows(scope, moved)
        if (deltaY === 0 && moved !== 0) {
          if (reversed || dt > RELEASE_VELOCITY_MAX_AGE_MS) {
            scope.touchGesture.velY = 0
          }
          if (!reversed) {
            updateTouchVelocity(scope, moved, dt)
          }
          // Moving a row counts as scroll even inside tap slop.
          const rowHeight = getCellHeight(scope) * getTotalScale(scope)
          if (scope.tapCandidate && Math.abs(y - scope.tapCandidate.y) >= rowHeight) {
            scope.tapCandidate = null
          }
        } else if (shouldRouteScrollToTerminalInput(scope)) {
          if (reversed || dt > RELEASE_VELOCITY_MAX_AGE_MS) {
            scope.touchGesture.velY = 0
          }
          if (scope.touchGesture.accumDelta * deltaY < 0) {
            scope.touchGesture.accumDelta = 0
          }
          // A last-moment correction moves the requested rows without launching a second fling.
          if (!reversed) {
            updateTouchVelocity(scope, deltaY, dt)
          }
          resetSmoothScrollOffset(scope)
          const effectiveCellH = getCellHeight(scope) * getTotalScale(scope)
          scope.touchGesture.accumDelta += deltaY
          const lines = Math.trunc(scope.touchGesture.accumDelta / effectiveCellH)
          if (lines !== 0) {
            scope.touchGesture.accumDelta -= lines * effectiveCellH
            lastInputLines = lines
            routeScrollLines(scope, lines, x, y)
            // Moving a row counts as scroll even inside tap slop.
            scope.tapCandidate = null
          }
        } else if (enqueueNormalBufferScrollDelta(scope, deltaY)) {
          updateTouchVelocity(scope, deltaY, dt)
        } else {
          scope.touchGesture.velY = 0
        }
        scope.touchGesture.lastX = x
        scope.touchGesture.lastY = y
      }
    },
    { capture: true, passive: false }
  )

  targetSurface.addEventListener(
    'touchend',
    function (e) {
      // A swipe handed to the page ends there, with no momentum or tap here.
      const blocked = targetSurface !== scope.surface || endPageSwipe(scope, 'end')
      if (blocked || dispatcherShouldBlockSurface(scope)) {
        return
      }
      if (!scope.term || !scope.touchGesture.active) {
        return
      }

      const touches = touchesInRoot(scope.root, e.touches)
      if (scope.touchGesture.isPinching && touches.length < 2) {
        scope.touchGesture.isPinching = false
        // Commit pinch to a whole point size, reset transient zoom, and let native resize the PTY to the reflowed grid.
        const target = pinchedTerminalTextScale(
          scope.currentTextScale,
          scope.currentTextScale * scope.userScale
        )
        const changed = target !== scope.currentTextScale
        scope.userScale = 1
        scope.panX = 0
        scope.panY = scope.newestPanY
        scope.panMoved = false
        applyTextScale(scope, target)
        updateTransform(scope)
        notify(scope, { type: 'font-scale-changed', fontScale: target })
        if (changed) {
          notify(scope, { type: 'haptic', kind: 'selection' })
        }
        if (touches.length === 1) {
          scope.touchGesture.lastX = touches[0].clientX
          scope.touchGesture.lastY = touches[0].clientY
          scope.touchGesture.lastTime = Date.now()
          scope.touchGesture.velY = 0
          scope.touchGesture.accumDelta = 0
        }
        return
      }

      if (touches.length === 0) {
        scope.touchGesture.active = false
        scheduleKeyboardAvoidanceMetrics(scope)
        // A finger resting after its last move has no remaining momentum to launch.
        const rested = Date.now() - scope.touchGesture.lastTime > RELEASE_VELOCITY_MAX_AGE_MS
        let vel = rested ? 0 : scope.touchGesture.velY
        const FRICTION = 0.972
        const minVelocity = () =>
          (getCellHeight(scope) * getTotalScale(scope)) / SLOWEST_FLING_ROW_MS
        let lastMomentumTime = performance.now()
        function momentumStep(frameTime: number) {
          const elapsed = Math.max(1, Math.min(50, frameTime - lastMomentumTime))
          lastMomentumTime = frameTime
          vel *= FRICTION ** (elapsed / 16)
          if (Math.abs(vel) < minVelocity()) {
            scope.touchGesture.momentumId = null
            return
          }
          const delta = panDesktopRows(scope, vel * elapsed)
          if (delta === 0) {
            scope.touchGesture.momentumId = scheduleDocumentFrame(scope, momentumStep)
            return
          }
          if (shouldRouteScrollToTerminalInput(scope)) {
            resetSmoothScrollOffset(scope)
            const effectiveCellH = getCellHeight(scope) * getTotalScale(scope)
            scope.touchGesture.accumDelta += delta
            const lines = Math.trunc(scope.touchGesture.accumDelta / effectiveCellH)
            if (lines !== 0) {
              scope.touchGesture.accumDelta -= lines * effectiveCellH
              routeScrollLines(scope, lines, scope.touchGesture.lastX, scope.touchGesture.lastY)
            }
          } else if (!applyNormalBufferScrollDelta(scope, delta)) {
            scope.touchGesture.momentumId = null
            return
          }
          scope.touchGesture.momentumId = scheduleDocumentFrame(scope, momentumStep)
        }
        if (Math.abs(vel) > minVelocity()) {
          scope.touchGesture.momentumId = scheduleDocumentFrame(scope, momentumStep)
        }
      }
    },
    { capture: true, passive: true }
  )

  targetSurface.addEventListener(
    'touchcancel',
    function () {
      if (targetSurface !== scope.surface) {
        return
      }
      endPageSwipe(scope, 'cancel')
      if (
        scope.touchGesture.active &&
        scope.interactionActive &&
        shouldRouteScrollToTerminalInput(scope)
      ) {
        notify(scope, { type: 'terminal-interaction' })
      }
      stopSurfaceTouchGestures(scope)
      resetSmoothScrollOffset(scope)
    },
    { capture: true, passive: true }
  )
}

export function startSurfaceTouchGestures(scope: TerminalDocumentScope) {
  attachSurfaceEventHandlers(scope, scope.surface!)
}
