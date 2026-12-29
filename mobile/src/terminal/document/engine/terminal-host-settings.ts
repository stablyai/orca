import type { TerminalDocumentScope } from '../document-scope'
import { enqueueReplayUpdate } from './write-queue'

// The page sends the host's Scrollback Rows (already capped for phone memory) and Word Separator.
export function applyTerminalHostSettings(
  scope: TerminalDocumentScope,
  scrollbackRows: unknown,
  wordSeparator: unknown
) {
  if (typeof wordSeparator === 'string') {
    scope.wordSeparator = wordSeparator
  }
  if (
    typeof scrollbackRows !== 'number' ||
    !Number.isFinite(scrollbackRows) ||
    scrollbackRows <= 0 ||
    scrollbackRows === scope.scrollbackRows
  ) {
    return
  }
  scope.scrollbackRows = scrollbackRows
  // Test retention at the new height. A pending shrink can otherwise discard history.
  const pending = scope.pendingReplayUpdates
  if (pending?.size) {
    enqueueReplayUpdate(scope, pending, () => applyScrollback(scope, scrollbackRows))
    return
  }
  applyScrollback(scope, scrollbackRows)
}

function applyScrollback(scope: TerminalDocumentScope, scrollbackRows: number) {
  // A full buffer keeps its size until the next init: under a full-screen program a smaller scrollback
  // drops normal-screen rows unseen, since only the active screen's onTrim is observed.
  const term = scope.term
  if (term) {
    // A previous request may have been deferred. Only the applied limit tells us if rows were trimmed.
    const limit = Math.min(term.options.scrollback, scrollbackRows) + (term.rows || 0)
    const heldRows = term.buffer.normal?.length ?? term.buffer.active.length
    if (heldRows >= limit) {
      return
    }
  }
  // The guarded live terminal and an empty pre-ready one; an outgoing terminal mid-swap keeps its rows.
  for (const term of [scope.term, scope.provisionalTerm]) {
    if (term) {
      // A scrollback-only resize resets xterm's scroll region and right-margin wrap on both screens.
      const buffers = term._core?.buffers
      const saved = [buffers?.normal, buffers?.alt].map((buffer) => {
        if (buffer) {
          const { scrollTop, scrollBottom, x, savedX } = buffer
          return { buffer, margins: { scrollTop, scrollBottom, x, savedX } }
        }
        return undefined
      })
      term.options.scrollback = scrollbackRows
      for (const state of saved) {
        if (state) {
          Object.assign(state.buffer, state.margins)
        }
      }
    }
  }
}
