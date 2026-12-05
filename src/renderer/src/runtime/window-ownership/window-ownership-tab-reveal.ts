import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { useAppStore } from '@/store/index'

/** Select and focus a specific tab inside a window after cross-window routing (Cmd+J, S10). */
export function selectRevealedTabInWorktree(worktreeId: string, tabId: string): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === tabId
  )
  if (!tab) {
    return false
  }
  if (tab.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({ worktreeId, tabId })
  }
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId })
  if (tab.contentType === 'terminal') {
    const activeLeafId = state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId ?? null
    focusTerminalTabSurface(tab.entityId, activeLeafId)
  }
  return true
}
