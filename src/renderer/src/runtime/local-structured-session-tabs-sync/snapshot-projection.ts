import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import type { WebSessionTabsSyncState } from '../web-session-tabs-sync/state'

/** Narrow a host inventory snapshot to its structured agent-session tabs, following an initial chat over an untouched Setup tab. */
export function projectLocalStructuredSessionTabs(
  snapshot: RuntimeMobileSessionTabsResult,
  state?: WebSessionTabsSyncState
): RuntimeMobileSessionTabsResult {
  const projected = projectAgentSessionTabsSnapshot(snapshot)
  return state
    ? followInitialChatOverUntouchedSetup(state, snapshot.worktree, projected)
    : projected
}

/** Follow a host-activated initial chat when a background workspace only holds its untouched Setup tab. */
export function followInitialChatOverUntouchedSetup(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  projected: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  if (
    state.activeWorktreeId === worktreeId ||
    projected.navigationIntent === 'follow' ||
    projected.activeTabType !== 'agent-session' ||
    !projected.activeTabId
  ) {
    return projected
  }
  const activeChat = projected.tabs.find(
    (tab) => tab.type === 'agent-session' && tab.id === projected.activeTabId
  )
  const setupTabId =
    activeChat?.type === 'agent-session' ? activeChat.replacesSetupTabId : undefined
  if (!setupTabId) {
    return projected
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const existingTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const soleGroup = groups.length === 1 ? groups[0] : undefined
  const soleTab = existingTabs.length === 1 ? existingTabs[0] : undefined
  if (
    !soleGroup ||
    !soleTab ||
    soleTab.id !== setupTabId ||
    soleTab.contentType !== 'terminal' ||
    soleTab.isPinned ||
    soleTab.lastFocusedAt !== undefined ||
    (soleGroup.recentTabIds?.length ?? 0) > 0 ||
    soleGroup.activeTabId !== soleTab.id
  ) {
    return projected
  }
  return { ...projected, navigationIntent: 'follow' }
}
