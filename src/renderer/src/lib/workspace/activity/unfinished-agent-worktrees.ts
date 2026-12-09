import { getTabIdToWorktreeId } from '../tabs/tab-worktree-index'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  parseAgentStatusPaneIdentity,
  resolveAgentStatusWorktreeId
} from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'

/** Workspaces with an agent still working or asking the user, however stale its status: its terminal is alive, or it is a chat. */
export function getWorktreeIdsWithUnfinishedAgent(
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry> | null | undefined,
  tabsByWorktree: Record<string, readonly { id: string }[]> | null | undefined,
  ptyIdsByTabId: Record<string, string[]> | null | undefined
): Set<string> {
  const result = new Set<string>()
  if (!agentStatusByPaneKey || agentStatusByPaneKey.size === 0) {
    return result
  }
  let worktreeIdByTabId: ReadonlyMap<string, string> | null = null
  for (const entry of agentStatusByPaneKey.values()) {
    if (entry.state === 'done' || entry.restoredUnconfirmed) {
      continue
    }
    const tabId = parseAgentStatusPaneIdentity(entry.paneKey)?.tabId
    const alive =
      chatPaneKeySessionId(entry.paneKey) !== null ||
      (ptyIdsByTabId != null && tabId !== undefined && tabHasLivePty(ptyIdsByTabId, tabId))
    if (!alive) {
      continue
    }
    worktreeIdByTabId ??= getTabIdToWorktreeId(tabsByWorktree)
    const worktreeId = resolveAgentStatusWorktreeId(entry, worktreeIdByTabId)
    if (worktreeId) {
      result.add(worktreeId)
    }
  }
  return result
}
