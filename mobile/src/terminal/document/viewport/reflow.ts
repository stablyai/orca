import { applyFitScale } from './fit-scale'
import { isAlternateBufferActive } from '../surface-input/mouse-input-encoding'
import { updateScrollIndicator } from './viewport-transform'
import { emitKeyboardAvoidanceMetrics } from './keyboard-avoidance-metrics'
import { resizeTerminal } from './resize-terminal'
import type { TerminalDocumentScope } from '../document-scope'

// Rewrap scrollback after PTY width changes; skip alternate screens, whose full repaints can lose SGR under local resize.
export function reflow(scope: TerminalDocumentScope, cols: number, rows: number) {
  if (!scope.term || isAlternateBufferActive(scope)) {
    return
  }
  const nextCols = cols || scope.term.cols
  const nextRows = rows || scope.term.rows
  if (nextCols === scope.term.cols && nextRows === scope.term.rows) {
    return
  }
  scope.initRows = nextRows
  resizeTerminal(scope, nextCols, nextRows)
  applyFitScale(scope, 'reflow-msg')
  updateScrollIndicator(scope, false)
  emitKeyboardAvoidanceMetrics(scope)
}
