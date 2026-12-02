import '../../../../../../shared/agent-session/lifecycle/resume/agent-session-start-time'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { parseAgentStatusPaneIdentity } from '../../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'

export function tabFromWorktreeAttributedStatusEntry(
  entry: AgentStatusEntry,
  effectiveStartedAt: number,
  representedTab?: Tab
): TerminalTab | null {
  const parsed = parseAgentStatusPaneIdentity(entry.paneKey, representedTab)
  if (!parsed || !entry.worktreeId) {
    return null
  }
  return {
    id: parsed.tabId,
    ptyId: null,
    worktreeId: entry.worktreeId,
    title: entry.terminalTitle ?? 'Agent',
    customTitle: null,
    color: null,
    isPinned: representedTab?.isPinned,
    sortOrder: Number.MAX_SAFE_INTEGER,
    // Missing-tab rows retain their original ordering clock; stateStartedAt changes with status.
    createdAt: effectiveStartedAt
  }
}
