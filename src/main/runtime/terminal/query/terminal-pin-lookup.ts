import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'

export function terminalPinLookupIdentity(
  terminal: Pick<RuntimeTerminalSummary, 'worktreeId' | 'tabId'>,
  rawWorktreeId?: string,
  recordedTabId?: string | null
): { worktreeId: string; tabId: string } {
  return {
    worktreeId: rawWorktreeId ?? terminal.worktreeId,
    tabId: recordedTabId ?? terminal.tabId
  }
}
