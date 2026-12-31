import type { TerminalDocumentScope } from '../document-scope'
import { fitDimensionsFromCell } from '../../viewport/terminal-grid-fit'
import { getCellHeight, getCellWidth, getTotalScale } from './cell-metrics'
import { scheduleKeyboardAvoidanceMetrics } from './keyboard-avoidance-metrics'
import { updateTransform } from './viewport-transform'

/** How far a grid the computer chose runs past the bottom of the screen; 0 for one that fits, or the phone's own. */
function hiddenHeight(scope: TerminalDocumentScope): number {
  const { term, hostFrame } = scope
  if (!term || !hostFrame) {
    return 0
  }
  const cell = { cellWidth: getCellWidth(scope), cellHeight: getCellHeight(scope) }
  const phoneGrid = fitDimensionsFromCell(cell, hostFrame.width, hostFrame.height)
  if (phoneGrid?.cols === term.cols) {
    return 0
  }
  const drawn = term.rows * cell.cellHeight * getTotalScale(scope)
  return Math.max(0, drawn - scope.viewportRect().height)
}

/** Where the last row in use shows: the prompt, and what is typed at it. */
function newestPan(scope: TerminalDocumentScope): number {
  const term = scope.term!
  const buffer = term.buffer.active
  const emptyRows =
    buffer.type === 'alternate' || buffer.baseY > 0 ? 0 : term.rows - buffer.cursorY - 1
  return Math.min(0, emptyRows * getCellHeight(scope) * getTotalScale(scope) - hiddenHeight(scope))
}

function movePan(scope: TerminalDocumentScope, next: number): void {
  if (next === scope.panY) {
    return
  }
  scope.panY = next
  updateTransform(scope)
  // The app lifts a terminal by what is drawn, but not while a finger holds it.
  if (!scope.touchGesture.active) {
    scheduleKeyboardAvoidanceMetrics(scope)
  }
}

/** A new fit keeps rows a finger moved to; otherwise the newest ones show. */
export function fitPan(scope: TerminalDocumentScope): void {
  if (!scope.term) {
    return
  }
  scope.newestPanY = newestPan(scope)
  scope.panY = scope.panMoved
    ? Math.min(0, Math.max(-hiddenHeight(scope), scope.panY))
    : scope.newestPanY
}

export function panToNewestRows(scope: TerminalDocumentScope): void {
  scope.newestPanY = newestPan(scope)
  scope.panMoved = false
  movePan(scope, scope.newestPanY)
}

/** Output keeps the prompt in view, until a finger has moved the rows away from it. */
export function followNewestRows(scope: TerminalDocumentScope): void {
  const held = scope.panMoved || scope.touchGesture.isPinching
  if (scope.term && !held && hiddenHeight(scope) > 0) {
    panToNewestRows(scope)
  }
}

/** Moves the rows with the finger as far as they go; returns what is left for the scrollback. */
export function panDesktopRows(scope: TerminalDocumentScope, deltaY: number): number {
  const hidden = hiddenHeight(scope)
  if (hidden === 0) {
    return deltaY
  }
  const wanted = scope.panY - deltaY
  const next = Math.min(0, Math.max(-hidden, wanted))
  movePan(scope, next)
  scope.panMoved = next > scope.newestPanY
  return next - wanted
}
