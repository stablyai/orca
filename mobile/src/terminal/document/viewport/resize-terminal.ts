import type { TerminalDocumentScope } from '../document-scope'
import { readScrollAnchor, scrollToAnchor } from './scroll-anchor'

/** Resizes the grid and keeps what is being read in view: the newest rows, or the line scrolled back to. */
export function resizeTerminal(scope: TerminalDocumentScope, cols: number, rows: number) {
  const term = scope.term
  if (!term) {
    return
  }
  // Queued output and a new height drop rows for real, so settle both before the rewrap.
  if (cols !== term.cols) {
    term._core?._writeBuffer?.flushSyncAttempt?.()
  }
  const anchor = readScrollAnchor(term)
  term.resize(term.cols, rows)
  if (cols !== term.cols) {
    // xterm's insert and trim events for a narrowing rewrap misplace rows in a full buffer, and a
    // widening one reports nothing, so stored rows skip the rewrap.
    scope.rewrappingRows = true
    try {
      term.resize(cols, rows)
    } finally {
      scope.rewrappingRows = false
    }
  }
  if (anchor) {
    scrollToAnchor(term, anchor)
  } else {
    term.scrollToBottom()
  }
}
