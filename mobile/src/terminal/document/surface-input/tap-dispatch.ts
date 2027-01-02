import { handleDragMove, grabSelectionHandle, stopEdgeScroll } from '../selection/selection-overlay'
import { cancelSelect, enterSelect } from '../selection/selection-mode'
import { isStartFirst } from '../selection/selection-range'
import { notify } from '../host-bridge/host-notify'
import { viewportToCell } from '../viewport/viewport-cell'
import type { TerminalDocumentScope } from '../document-scope'
import { queuedNormalBufferScrollReachesRow } from '../viewport/normal-buffer-smooth-scroll'
import {
  blurActiveElementInDocument,
  notifyTerminalSurfaceTap,
  resolveTerminalSurfaceTap
} from './surface-tap'
import {
  elementInRoot,
  isIOSWebView,
  eventTargetInRoot,
  touchesInRoot,
  type TerminalDocumentTargetContainer
} from '../document-host-seams'

const LONG_PRESS_MS = 500

const LONG_PRESS_SLOP = 10

export const TAP_SLOP = 24

const TAP_MAX_MS = 700
const DOUBLE_TAP_MS = 280
const DOUBLE_TAP_RADIUS = 20

function takePendingTap(scope: TerminalDocumentScope) {
  const pending = scope.pendingTap
  if (pending) {
    clearTimeout(pending.timer)
    scope.pendingTap = null
  }
  return pending
}

export function flushPendingTap(scope: TerminalDocumentScope) {
  const pending = takePendingTap(scope)
  if (scope.interactionActive && scope.selMode !== 'select') {
    pending?.fire?.()
  }
}

export function resetTapDispatch(scope: TerminalDocumentScope) {
  takePendingTap(scope)
  scope.touchDispatch.handleGrab = null
  clearLongPress(scope)
  scope.tapCandidate = null
}

// A wide character can be hit on either cell. Prefer a word over a stray separator or blank.
function tapPriority(scope: TerminalDocumentScope, cell: { col: number; row: number }) {
  const line = scope.term?.buffer.active.getLine(cell.row)
  const hit = line?.getCell?.(cell.col)
  const glyph = hit?.getWidth?.() === 0 && cell.col > 0 ? line?.getCell?.(cell.col - 1) : hit
  const text = glyph?.getChars?.() ?? ''
  if (!text.trim()) {
    return 0
  }
  return /^[$\p{ID_Continue}]/u.test(text) && !scope.wordSeparator.includes(text) ? 2 : 1
}

function finishSurfaceTap(
  scope: TerminalDocumentScope,
  tap: NonNullable<TerminalDocumentScope['tapCandidate']>,
  e: TouchEvent
) {
  if (!isIOSWebView()) {
    notifyTerminalSurfaceTap(scope, tap.x, tap.y, true)
    return
  }
  const cell = viewportToCell(scope, tap.x, tap.y)
  if (tap.firstTap) {
    const duration = Date.now() - tap.t
    if (!cell || duration > DOUBLE_TAP_MS) {
      if (duration < LONG_PRESS_MS) {
        tap.firstTap.fire?.()
      }
      return
    }
    e.preventDefault()
    const first = viewportToCell(scope, tap.firstTap.x, tap.firstTap.y)
    const chosen = first && tapPriority(scope, first) >= tapPriority(scope, cell) ? first : cell
    enterSelect(scope, chosen.col, chosen.row, 'double-tap')
    return
  }
  const fire = tap.dismissOnly ? undefined : resolveTerminalSurfaceTap(scope, tap.x, tap.y, true)
  const target = cell && scope.term?.buffer.active.getLine(cell.row)?.getCell?.(cell.col)
  if (
    !cell ||
    (target?.getWidth?.() === 1 && !target.getChars?.()) ||
    Date.now() - tap.t > DOUBLE_TAP_MS
  ) {
    fire?.()
    return
  }
  const timer = setTimeout(() => flushPendingTap(scope), DOUBLE_TAP_MS)
  scope.pendingTap = { x: tap.x, y: tap.y, timer, fire }
}

export type TerminalTouchDispatch = {
  mode: string
  touchId: number | null
  touchIds: number[] | null
  handleGrab: ReturnType<typeof grabSelectionHandle> | null
}

function touchById(touches: ArrayLike<Touch>, id: number | null) {
  for (let i = 0; i < touches.length; i++) {
    if (touches[i].identifier === id) {
      return touches[i]
    }
  }
  return null
}

function targetInside(target: EventTarget | null, el: TerminalDocumentTargetContainer | null) {
  if (!target || !el) {
    return false
  }
  return el.contains(target)
}

export function clearLongPress(scope: TerminalDocumentScope) {
  if (scope.longPressTimer) {
    clearTimeout(scope.longPressTimer)
    scope.longPressTimer = null
  }
  scope.longPressOrigin = null
}

function armLongPress(scope: TerminalDocumentScope, touch: Touch) {
  scope.longPressOrigin = { x: touch.clientX, y: touch.clientY, identifier: touch.identifier }
  scope.longPressTimer = setTimeout(function () {
    scope.longPressTimer = null
    if (!scope.longPressOrigin) {
      return
    }
    const c = viewportToCell(scope, scope.longPressOrigin.x, scope.longPressOrigin.y)
    if (!c) {
      return
    }
    enterSelect(scope, c.col, c.row)
    // Keep the long-press finger on its selection instead of scrolling underneath.
    if (scope.sel && scope.touchDispatch.mode === 'surface') {
      scope.sel.activeHandle = 'end'
      scope.touchDispatch.mode = 'select-drag'
      scope.touchDispatch.touchId = scope.longPressOrigin.identifier
      scope.tapCandidate = null
    }
  }, LONG_PRESS_MS)
}

function touchSlopExceeded(scope: TerminalDocumentScope, t: Touch) {
  if (!scope.longPressOrigin) {
    return false
  }
  const dx = Math.abs(t.clientX - scope.longPressOrigin.x)
  const dy = Math.abs(t.clientY - scope.longPressOrigin.y)
  return dx + dy > LONG_PRESS_SLOP
}

// Suppress surface handlers while document dispatch owns a selection-handle drag.
export function dispatcherShouldBlockSurface(scope: TerminalDocumentScope) {
  return !scope.interactionActive || scope.touchDispatch.mode === 'select-drag'
}

// Use identical capture options for listener registration and removal.
const CAPTURE_ACTIVE = { capture: true, passive: false }
const CAPTURE_PASSIVE = { capture: true, passive: true }

// Touch targets stay at their start element, so owned drags still belong here after crossing the host edge.
function touchIsThisDocuments(scope: TerminalDocumentScope, e: { target: EventTarget | null }) {
  return scope.interactionActive && eventTargetInRoot(scope.root, e.target)
}

function onDocumentTouchStart(scope: TerminalDocumentScope, e: TouchEvent) {
  if (!touchIsThisDocuments(scope, e)) {
    return
  }
  const touches = touchesInRoot(scope.root, e.touches)
  const t = touches[0]
  const target = e.target
  const onHandle = target === scope.handleStart || target === scope.handleEnd
  const inOverlay = targetInside(target, scope.selectionOverlay)
  const inSurface = targetInside(target, scope.surface)
  const inContainer =
    !inSurface &&
    targetInside(target, scope.container ?? elementInRoot(scope.root, 'terminal-container'))
  // Only fresh single-finger surface touches can arm taps; clear stale candidates before handle drags, pinches or dismissals.
  scope.tapCandidate = null

  scope.touchDispatch.handleGrab = null
  const pending = takePendingTap(scope)
  const second =
    !!pending &&
    touches.length === 1 &&
    inSurface &&
    Math.hypot(t.clientX - pending.x, t.clientY - pending.y) <= DOUBLE_TAP_RADIUS
  if (pending && !second && touches.length === 1 && inSurface && scope.selMode !== 'select') {
    pending.fire?.()
  }

  if (touches.length === 2) {
    if (scope.selMode === 'select') {
      notify(scope, { type: 'mobile-clip-cancel-by-pinch' })
      cancelSelect(scope)
    }
    scope.touchDispatch.mode = 'pinch'
    scope.touchDispatch.touchIds = [touches[0].identifier, touches[1].identifier]
    clearLongPress(scope)
    return
  }

  if (onHandle && scope.selMode === 'select') {
    const selection = scope.sel!
    const grab = isIOSWebView() ? grabSelectionHandle(scope, t) : null
    scope.touchDispatch.handleGrab = grab
    const isStartHandle = grab ? grab.isStart : target === scope.handleStart
    const anchorIsFirst = isStartFirst(selection.anchor, selection.focus)
    selection.activeHandle = isStartHandle === anchorIsFirst ? 'start' : 'end'
    scope.touchDispatch.mode = 'select-drag'
    scope.touchDispatch.touchId = t.identifier
    e.preventDefault()
    return
  }

  if (inOverlay) {
    return
  }

  if (inSurface) {
    scope.touchDispatch.mode = 'surface'
    scope.touchDispatch.touchId = t.identifier
    const dismissOnly = scope.selMode === 'select'
    if (dismissOnly) {
      cancelSelect(scope)
      // A touch that ended a selection stays the terminal's, never a sidebar swipe.
      scope.touchGesture.keepTouchId = t.identifier
      // On iOS the same touch can start a double-tap on a different word.
      if (!isIOSWebView()) {
        return
      }
    } else {
      armLongPress(scope, t)
    }
    scope.tapCandidate = {
      x: t.clientX,
      y: t.clientY,
      t: Date.now(),
      identifier: t.identifier,
      firstTap: second ? pending : undefined,
      dismissOnly
    }
    return
  }

  if (inContainer && scope.selMode === 'select') {
    cancelSelect(scope)
    return
  }

  if (inContainer && touches.length === 1 && t) {
    // Tapping empty ground below/beside a short grid still focuses keyboard without claiming swipes.
    scope.touchDispatch.mode = 'container'
    scope.touchDispatch.touchId = t.identifier
    scope.tapCandidate = { x: t.clientX, y: t.clientY, t: Date.now(), identifier: t.identifier }
  }
}

function moveTouchHandle(scope: TerminalDocumentScope, handle: string, t: Touch) {
  const grab = scope.touchDispatch.handleGrab
  handleDragMove(
    scope,
    handle,
    t.clientX + (grab?.offsetX ?? 0),
    t.clientY + (grab?.offsetY ?? 0),
    grab ? t.clientY - grab.startY : undefined
  )
}

function onDocumentTouchMove(scope: TerminalDocumentScope, e: TouchEvent) {
  if (!touchIsThisDocuments(scope, e)) {
    return
  }
  const touches = touchesInRoot(scope.root, e.touches)
  if (scope.touchDispatch.mode === 'select-drag') {
    const t = touchById(touches, scope.touchDispatch.touchId)
    if (!t || !scope.sel || !scope.sel.activeHandle) {
      return
    }
    e.preventDefault()
    moveTouchHandle(scope, scope.sel.activeHandle, t)
    return
  }
  if (
    scope.touchDispatch.mode === 'surface' ||
    scope.touchDispatch.mode === 'pinch' ||
    scope.touchDispatch.mode === 'container'
  ) {
    if (scope.longPressTimer && touches.length === 1 && touchSlopExceeded(scope, touches[0])) {
      clearLongPress(scope)
    }
    // Disqualify taps independently of long-press slop so short jitter still opens the touched link/path.
    if (scope.tapCandidate && touches.length === 1) {
      const mt = touches[0]
      if (mt.identifier === scope.tapCandidate.identifier) {
        const dx = Math.abs(mt.clientX - scope.tapCandidate.x)
        const dy = Math.abs(mt.clientY - scope.tapCandidate.y)
        if (
          scope.tapCandidate.firstTap || scope.tapCandidate.dismissOnly
            ? Math.hypot(dx, dy) > LONG_PRESS_SLOP
            : dx + dy > TAP_SLOP
        ) {
          scope.tapCandidate = null
        }
      }
    } else if (touches.length !== 1) {
      scope.tapCandidate = null
    }
  }
}

function onDocumentTouchEnd(scope: TerminalDocumentScope, e: TouchEvent) {
  if (!touchIsThisDocuments(scope, e)) {
    return
  }
  const touches = touchesInRoot(scope.root, e.touches)
  if (scope.touchDispatch.mode === 'select-drag') {
    // A one-cell adjustment can end before WebKit delivers the last touchmove.
    if (scope.touchDispatch.handleGrab && scope.sel?.activeHandle) {
      const released = touchById(e.changedTouches, scope.touchDispatch.touchId)
      if (released) {
        moveTouchHandle(scope, scope.sel.activeHandle, released)
      }
    }
    scope.touchDispatch.handleGrab = null
    if (scope.sel) {
      scope.sel.activeHandle = null
    }
    stopEdgeScroll(scope)
    scope.touchDispatch.mode = 'idle'
    scope.touchDispatch.touchId = null
    return
  }
  if (scope.touchDispatch.mode === 'pinch') {
    if (touches.length < 2) {
      scope.touchDispatch.mode = touches.length === 1 ? 'surface' : 'idle'
      scope.touchDispatch.touchIds = null
      if (touches.length === 1) {
        scope.touchDispatch.touchId = touches[0].identifier
      }
    }
    return
  }
  if (scope.touchDispatch.mode === 'surface') {
    // Use the tap candidate’s origin; long-press origin may be cleared by harmless finger jitter.
    if (
      touches.length === 0 &&
      scope.tapCandidate &&
      scope.selMode !== 'select' &&
      Date.now() - scope.tapCandidate.t <= TAP_MAX_MS &&
      // Release can precede a queued row-scroll frame; cancelled-out movement remains a tap.
      !queuedNormalBufferScrollReachesRow(scope)
    ) {
      // This capture listener runs before the surface touchend; a dispatched tap leaves no release velocity to coast.
      scope.touchGesture.velY = 0
      finishSurfaceTap(scope, scope.tapCandidate, e)
    }
    clearLongPress(scope)
    scope.tapCandidate = null
    if (touches.length === 0) {
      scope.touchDispatch.mode = 'idle'
      scope.touchDispatch.touchId = null
    }
    return
  }
  if (scope.touchDispatch.mode === 'container') {
    if (
      touches.length === 0 &&
      scope.tapCandidate &&
      scope.selMode !== 'select' &&
      Date.now() - scope.tapCandidate.t <= TAP_MAX_MS
    ) {
      blurActiveElementInDocument(scope)
      notify(scope, { type: 'terminal-tap' })
    }
    scope.tapCandidate = null
    if (touches.length === 0) {
      scope.touchDispatch.mode = 'idle'
      scope.touchDispatch.touchId = null
    }
  }
}

function onDocumentTouchCancel(scope: TerminalDocumentScope, e: TouchEvent) {
  if (!touchIsThisDocuments(scope, e)) {
    return
  }
  resetTapDispatch(scope)
  stopEdgeScroll(scope)
  if (scope.touchDispatch.mode === 'select-drag' && scope.sel) {
    scope.sel.activeHandle = null
  }
  scope.touchDispatch.mode = 'idle'
  scope.touchDispatch.touchId = null
  scope.touchDispatch.touchIds = null
}

// Document listeners outlive replaced host elements; install and undo them per mount.
export function startTapDispatch(scope: TerminalDocumentScope) {
  const start = (e: TouchEvent) => onDocumentTouchStart(scope, e)
  const move = (e: TouchEvent) => onDocumentTouchMove(scope, e)
  const end = (e: TouchEvent) => onDocumentTouchEnd(scope, e)
  const cancel = (e: TouchEvent) => onDocumentTouchCancel(scope, e)
  document.addEventListener('touchstart', start, CAPTURE_ACTIVE)
  document.addEventListener('touchmove', move, CAPTURE_ACTIVE)
  const endOptions = isIOSWebView() ? CAPTURE_ACTIVE : CAPTURE_PASSIVE
  document.addEventListener('touchend', end, endOptions)
  document.addEventListener('touchcancel', cancel, CAPTURE_PASSIVE)
  // Retain remover closures because removeEventListener matches each scope’s exact callback identity.
  scope.removeTapDispatch = () => {
    document.removeEventListener('touchstart', start, CAPTURE_ACTIVE)
    document.removeEventListener('touchmove', move, CAPTURE_ACTIVE)
    document.removeEventListener('touchend', end, endOptions)
    document.removeEventListener('touchcancel', cancel, CAPTURE_PASSIVE)
  }
}

export function stopTapDispatch(scope: TerminalDocumentScope) {
  if (scope.removeTapDispatch) {
    scope.removeTapDispatch()
    scope.removeTapDispatch = null
  }
  resetTapDispatch(scope)
}
