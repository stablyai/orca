import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  getActiveFloatingWorkspaceGroup,
  getFloatingWorkspaceVisibleTabs
} from './floating-workspace-terminal-actions'

function closeFloatingTab(tabId: string, guestOwned = false): void {
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId: FLOATING_TERMINAL_WORKTREE_ID, tabId },
    floatingPanelGuestOwned: guestOwned
  })
}

export function closeActiveFloatingTab(): boolean {
  const state = useAppStore.getState()
  const group = getActiveFloatingWorkspaceGroup(state)
  if (
    !group?.activeTabId ||
    !getFloatingWorkspaceVisibleTabs(state, group).some((tab) => tab.tabId === group.activeTabId)
  ) {
    return false
  }
  closeFloatingTab(group.activeTabId)
  return true
}

export function closeFloatingGuestTab(sourceId: string): void {
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.find(
      (item) => item.contentType === 'browser' && item.entityId === sourceId
    )
  if (tab) {
    closeFloatingTab(tab.id, true)
  }
}
