import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

/** One explorer tab per floating workspace: re-adding it surfaces the existing tab instead of stacking duplicates. */
export function ensureFloatingFileExplorerTab(targetGroupId?: string): string {
  const store = useAppStore.getState()
  const existing = (store.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []).find(
    (tab) => tab.contentType === 'file-explorer'
  )
  if (existing) {
    store.activateTab(existing.id)
    store.focusGroup(FLOATING_TERMINAL_WORKTREE_ID, existing.groupId)
    store.setActiveTabType('file-explorer', FLOATING_TERMINAL_WORKTREE_ID)
    return existing.id
  }
  const groupId =
    targetGroupId ??
    store.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ??
    store.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.[0]?.id ??
    store.ensureWorktreeRootGroup(FLOATING_TERMINAL_WORKTREE_ID)
  const tab = store.createUnifiedTab(FLOATING_TERMINAL_WORKTREE_ID, 'file-explorer', {
    label: translate('fileExplorer.tabTitle', 'File Explorer'),
    targetGroupId: groupId,
    activate: true
  })
  store.activateTab(tab.id)
  store.focusGroup(FLOATING_TERMINAL_WORKTREE_ID, tab.groupId)
  store.setActiveTabType('file-explorer', FLOATING_TERMINAL_WORKTREE_ID)
  return tab.id
}
