import type { TerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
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
  const previous = scope.scrollbackRows
  scope.scrollbackRows = scrollbackRows
  // Test retention at the new height. A pending shrink can otherwise discard history.
  const pending = scope.linkReplay?.pending
  if (pending?.size) {
    enqueueReplayUpdate(scope, pending, () => applyScrollback(scope, previous, scrollbackRows))
    return
  }
  applyScrollback(scope, previous, scrollbackRows)
}

function applyScrollback(scope: TerminalDocumentScope, previous: number, scrollbackRows: number) {
  const term = scope.term
  if (term) {
    // Preserve the existing refusal policy, including retries after a deferred request.
    const limit = Math.min(previous, scrollbackRows) + (term.rows || 0)
    const heldRows = term.buffer.normal?.length ?? term.buffer.active.length
    if (heldRows >= limit) {
      return
    }
    if (scope.linkReplay && term.options.scrollback !== scrollbackRows) {
      // A delayed expansion cannot restore lost rows. Match the exact slice xterm had parsed.
      const { submitted, limits } = scope.linkReplay
      const pending = term._core?._writeBuffer?._pendingData
      const offset = submitted === 0 ? 0 : typeof pending === 'number' ? submitted - pending : -1
      limits.push({ offset, rows: scrollbackRows })
    }
  }
  // The guarded live terminal and an empty pre-ready one; an outgoing terminal mid-swap keeps its rows.
  for (const term of [scope.term, scope.provisionalTerm]) {
    if (term) {
      setTerminalScrollback(term, scrollbackRows)
    }
  }
}

export function setTerminalScrollback(term: TerminalDocumentTerminal, scrollbackRows: number) {
  // A scrollback-only resize resets both screens' scroll regions, pending wraps and tab stops.
  const buffers = term._core?.buffers
  const saved = [buffers?.normal, buffers?.alt].map((buffer) => {
    if (buffer) {
      const { scrollTop, scrollBottom, x, savedX, tabs } = buffer
      return { buffer, margins: { scrollTop, scrollBottom, x, savedX, tabs: { ...tabs } } }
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
