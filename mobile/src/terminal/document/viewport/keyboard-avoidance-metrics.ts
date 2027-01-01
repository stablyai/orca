import { getMeasuredCellHeight, getTotalScale } from './cell-metrics'
import { notify } from '../host-bridge/host-notify'
import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentCell, TerminalDocumentLine } from '../document-terminal-shape'

type TerminalKeyboardAvoidanceMetrics = {
  cursorY: number
  contentBottomRow: number
  rows: number
  altScreen: boolean
  rowPitch: number
}

function lineHasVisibleContent(
  scope: TerminalDocumentScope,
  line: TerminalDocumentLine,
  cell: TerminalDocumentCell | null
) {
  if (line.translateToString(true).trim().length > 0) {
    return true
  }
  if (!cell || !line.getCell) {
    return false
  }
  const limit = Math.min(scope.term!.cols || 0, line.length || 0)
  for (let x = 0; x < limit; x++) {
    const current = line.getCell(x, cell)
    if (!current) {
      continue
    }
    if (!current.isBgDefault() || current.isInverse()) {
      return true
    }
    if (typeof current.isUnderline === 'function' && current.isUnderline()) {
      return true
    }
    if (typeof current.isStrikethrough === 'function' && current.isStrikethrough()) {
      return true
    }
    if (typeof current.isOverline === 'function' && current.isOverline()) {
      return true
    }
  }
  return false
}

function computeContentBottomRow(scope: TerminalDocumentScope) {
  if (!scope.term || !scope.term.buffer || !scope.term.buffer.active) {
    return 0
  }
  const buffer = scope.term.buffer.active
  const top = buffer.viewportY || 0
  const cell = buffer.getNullCell ? buffer.getNullCell() : null
  for (let y = (scope.term.rows || 0) - 1; y >= 0; y--) {
    try {
      const line = buffer.getLine(top + y)
      if (line && lineHasVisibleContent(scope, line, cell)) {
        return y
      }
    } catch {}
  }
  return 0
}

type KeyboardAvoidanceTracker = {
  last: TerminalKeyboardAvoidanceMetrics | null
  frameId: number | null
}

const trackers = new WeakMap<TerminalDocumentScope, KeyboardAvoidanceTracker>()

function trackerOf(scope: TerminalDocumentScope): KeyboardAvoidanceTracker {
  let tracker = trackers.get(scope)
  if (!tracker) {
    tracker = { last: null, frameId: null }
    trackers.set(scope, tracker)
  }
  return tracker
}

export function resetKeyboardAvoidanceMetrics(scope: TerminalDocumentScope) {
  const tracker = trackers.get(scope)
  if (!tracker) {
    return
  }
  if (tracker.frameId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(tracker.frameId)
  }
  tracker.frameId = null
  tracker.last = null
}

export function emitKeyboardAvoidanceMetrics(scope: TerminalDocumentScope) {
  if (!scope.term) {
    return
  }
  let alt = false
  try {
    alt =
      scope.term.buffer && scope.term.buffer.active && scope.term.buffer.active.type === 'alternate'
  } catch {}
  const rowPitch = getMeasuredCellHeight(scope) * getTotalScale(scope)
  // Rows panned off the top of the screen: the app places the keyboard by what is drawn.
  const above = rowPitch > 0 ? -scope.panY / rowPitch : 0
  const cursorRow =
    scope.term.buffer && scope.term.buffer.active ? scope.term.buffer.active.cursorY : 0
  const cursorY = cursorRow - above
  const contentBottomRow = alt ? 0 : computeContentBottomRow(scope) - above
  const rows = (scope.term.rows || 0) - above
  const tracker = trackerOf(scope)
  const prev = tracker.last
  if (
    prev &&
    prev.cursorY === cursorY &&
    prev.contentBottomRow === contentBottomRow &&
    prev.rows === rows &&
    prev.altScreen === alt &&
    prev.rowPitch === rowPitch
  ) {
    return
  }
  tracker.last = { cursorY, contentBottomRow, rows, altScreen: alt, rowPitch }
  notify(scope, {
    type: 'keyboard-avoidance-metrics',
    cursorY,
    contentBottomRow,
    rows,
    altScreen: alt,
    rowPitch
  })
}

// Coalesce high-frequency onWriteParsed bursts to at most one buffer scan + bridge post per animation frame.
export function scheduleKeyboardAvoidanceMetrics(scope: TerminalDocumentScope) {
  const tracker = trackerOf(scope)
  if (tracker.frameId !== null) {
    return
  }
  if (typeof requestAnimationFrame !== 'function') {
    emitKeyboardAvoidanceMetrics(scope)
    return
  }
  tracker.frameId = requestAnimationFrame(function () {
    tracker.frameId = null
    emitKeyboardAvoidanceMetrics(scope)
  })
}
