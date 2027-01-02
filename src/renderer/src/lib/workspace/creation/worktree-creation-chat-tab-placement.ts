import { useAppStore } from '@/store/index'

/** The tab a host opened for Setup before the chat existed. */
export function findHostStartedSetupTab(worktreeId: string): string | undefined {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []
  return tabs.length === 1 && tabs[0].contentType === 'terminal' ? tabs[0].id : undefined
}

/** Setup opens while the chat waits for its host, so it takes the first slot and the selection. Gives
 *  both to the chat while the workspace holds only these two and nobody pinned or looked at Setup. */
export function placeCreatedChatBeforeSetup(
  worktreeId: string,
  chatTabId: string,
  setupTabId: string
): void {
  const state = useAppStore.getState()
  const setup = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === setupTabId)
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const tabOrder = groups[0]?.tabOrder ?? []
  if (
    !setup ||
    setup.isPinned ||
    setup.lastFocusedAt !== undefined ||
    groups.length !== 1 ||
    tabOrder.length !== 2 ||
    !tabOrder.includes(setupTabId) ||
    !tabOrder.includes(chatTabId)
  ) {
    return
  }
  if (tabOrder[0] !== chatTabId) {
    state.reorderUnifiedTabs(groups[0].id, [chatTabId, setupTabId], { recordInteraction: false })
  }
  if (state.activeWorktreeId !== worktreeId) {
    state.activateTab(chatTabId, { worktreeId, recordFocus: false })
    state.setActiveTabType('agent-session', worktreeId)
  }
}
