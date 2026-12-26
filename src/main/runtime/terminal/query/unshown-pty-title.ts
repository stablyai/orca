import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { resolveTerminalTabTitle } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  readGeneratedTitlesEnabled,
  type SenderNamingStore
} from '../../orchestration/mailbox/senders/orchestration-sender-name'

/**
 * An unshown terminal's name: the tab bar's name for the tab saved with its PTY, else its rename or process title.
 * A rename made this run (manualTitle set, null for a reset) stands in for the saved custom name.
 */
export function unshownPtyTitle(
  sessions: { getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null },
  pty: Pick<RuntimePtyWorktreeRecord, 'worktreeId' | 'ptyId' | 'manualTitle'>,
  processTitle: string | null,
  store: SenderNamingStore | null | undefined
): string | null {
  const session = sessions.getWorkspaceSessionForWorktree(pty.worktreeId)
  const tab = session?.tabsByWorktree[pty.worktreeId]?.find((saved) => saved.ptyId === pty.ptyId)
  if (!tab) {
    return pty.manualTitle ?? processTitle
  }
  const customTitle = pty.manualTitle === undefined ? tab.customTitle : pty.manualTitle
  const named = { ...tab, customTitle, title: processTitle ?? tab.title }
  return resolveTerminalTabTitle(named, readGeneratedTitlesEnabled(store)) || null
}
