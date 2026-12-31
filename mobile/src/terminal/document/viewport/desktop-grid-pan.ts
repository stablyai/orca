import type { TerminalDocumentScope } from '../document-scope'
import { fitDimensionsFromCell } from '../../viewport/terminal-grid-fit'
import { getCellHeight, getCellWidth, getTotalScale } from './cell-metrics'
import { emitKeyboardAvoidanceMetrics } from './keyboard-avoidance-metrics'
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

/** Pans to the last row in use: the prompt, and what is typed at it. */
export function panToNewestRows(scope: TerminalDocumentScope): void {
  const hidden = hiddenHeight(scope)
  const term = scope.term!
  const buffer = term.buffer.active
  const emptyRows =
    buffer.type === 'alternate' || buffer.baseY > 0 ? 0 : term.rows - buffer.cursorY - 1
  scope.panY = Math.min(0, emptyRows * getCellHeight(scope) * getTotalScale(scope) - hidden)
  scope.newestPanY = scope.panY
}

/** Output keeps the prompt in view, until a finger has moved the rows away from it. */
export function followNewestRows(scope: TerminalDocumentScope): void {
  if (!scope.term || scope.panY > scope.newestPanY || hiddenHeight(scope) === 0) {
    return
  }
  const before = scope.panY
  panToNewestRows(scope)
  if (scope.panY !== before) {
    updateTransform(scope)
    emitKeyboardAvoidanceMetrics(scope)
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
  if (next !== scope.panY) {
    scope.panY = next
    updateTransform(scope)
  }
  return next - wanted
}
