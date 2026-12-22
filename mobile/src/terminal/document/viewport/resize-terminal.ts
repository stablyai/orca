import type { TerminalDocumentScope } from '../document-scope'
import { scheduleSizeDimRefresh } from '../dir-listing-size-dim'

export function resizeTerminal(scope: TerminalDocumentScope, cols: number, rows: number) {
  const term = scope.term
  if (!term) {
    return
  }
  scheduleSizeDimRefresh(scope)
  if (cols === term.cols) {
    term.resize(cols, rows)
    return
  }
  // Queued output and a new height drop rows for real, so settle both before the rewrap.
  term._core?._writeBuffer?.flushSyncAttempt?.()
  term.resize(term.cols, rows)
  // xterm's insert and trim events for a narrowing rewrap misplace rows in a full buffer, and a
  // widening one reports nothing, so stored rows skip the rewrap.
  scope.rewrappingRows = true
  try {
    term.resize(cols, rows)
  } finally {
    scope.rewrappingRows = false
  }
}
