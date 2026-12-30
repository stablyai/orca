import { markTerminalFollowOutput, type TerminalScrollIntentTarget } from './terminal-scroll-intent'

type TerminalScrollbackClearTarget = TerminalScrollIntentTarget & {
  hasSelection: () => boolean
  clearSelection: () => void
  clear: () => void
  scrollToBottom: () => void
}

export function clearTerminalScrollbackAndFollowOutput(
  terminal: TerminalScrollbackClearTarget
): void {
  // Why: clear() truncates rows without moving the selection, so it would copy replacement text.
  if (terminal.hasSelection()) {
    terminal.clearSelection()
  }
  terminal.clear()
  // clear() leaves native isUserScrolling latched; a zero-distance bottom scroll resets it.
  terminal.scrollToBottom()
  markTerminalFollowOutput(terminal)
}
