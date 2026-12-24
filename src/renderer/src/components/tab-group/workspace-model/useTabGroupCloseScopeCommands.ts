import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { captureWorkspaceEmptiedReaction } from '../../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { useBulkTabCloseConfirmation } from '../../terminal/tab-lifecycle/use-bulk-tab-close-confirmation'
import { displayedTabOrder } from '../../bots/bot-home-tab-order'
import { directionalCloseIds } from './directional-close-ids'
import type { BulkTabCloseScope } from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { appStoreActions } from '@/store/actions'
import { hiddenTabFolderTabs } from '../../tab-bar/folders/tab-folder-hidden-tabs'

export function useTabGroupCloseScopeCommands({
  groupId,
  worktreeId,
  closeItem,
  closeMany
}: {
  groupId: string
  worktreeId: string
  closeItem: (itemId: string, opts?: { skipEmptyCheck?: boolean }) => void
  closeMany: (itemIds: string[]) => void
}) {
  const closeEmptyGroup = appStoreActions.closeEmptyGroup
  const confirmBulkClose = useBulkTabCloseConfirmation()
  const selectTabIds = useCallback(
    (scope: BulkTabCloseScope, itemId?: string): string[] => {
      const state = useAppStore.getState()
      const group = (state.groupsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === groupId
      )
      if (!group) {
        return []
      }
      const tabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
        (tab) => tab.groupId === groupId
      )
      if (scope === 'editors') {
        return tabs
          .filter((tab) => isEditorTabContentType(tab.contentType) && !tab.isPinned)
          .map((tab) => tab.id)
      }
      if (scope === 'folder') {
        // A folder can still name a tab that has since moved to another pane; closing reaches only this one's.
        const members = new Set(group.folders?.find((folder) => folder.id === itemId)?.tabIds)
        return tabs.filter((tab) => members.has(tab.id) && !tab.isPinned).map((tab) => tab.id)
      }
      if (itemId === undefined || !tabs.some((tab) => tab.id === itemId)) {
        return []
      }
      // A close reaches only the tabs the strip shows, never those in a collapsed folder.
      const hidden = hiddenTabFolderTabs(state, worktreeId, groupId)
      const reach = tabs.filter((tab) => !hidden.has(tab.id))
      if (scope === 'others') {
        return reach.filter((tab) => tab.id !== itemId && !tab.isPinned).map((tab) => tab.id)
      }
      // Left and right of a tab as the bar draws them, with a bot's pinned Home first wherever it is stored.
      const reachIds = new Set(reach.map((tab) => tab.id))
      return directionalCloseIds(
        displayedTabOrder(group.tabOrder, tabs, worktreeId).filter((tabId) => reachIds.has(tabId)),
        reach,
        itemId,
        scope
      )
    },
    [groupId, worktreeId]
  )

  const closeGroup = useCallback(() => {
    const whenEmptied = captureWorkspaceEmptiedReaction(worktreeId)
    const items = [...(useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? [])].filter(
      (item) => item.groupId === groupId
    )
    for (const item of items) {
      closeItem(item.id, { skipEmptyCheck: true })
    }
    // Why: closing tabs doesn't remove the group shell; empty split groups are layout state, collapse the placeholder pane here.
    closeEmptyGroup(worktreeId, groupId)
    whenEmptied()
  }, [closeEmptyGroup, closeItem, groupId, worktreeId])

  const closeAllEditorTabsInGroup = useCallback(() => {
    confirmBulkClose(
      'editors',
      () => selectTabIds('editors'),
      (ids) => {
        for (const id of ids) {
          closeItem(id)
        }
      }
    )
  }, [closeItem, confirmBulkClose, selectTabIds])

  const closeOthers = useCallback(
    (itemId: string) => {
      // Why: store closeOtherTabs strands dirty files if the save dialog is cancelled; route via closeMany to stay dirty-aware.
      confirmBulkClose('others', () => selectTabIds('others', itemId), closeMany)
    },
    [closeMany, confirmBulkClose, selectTabIds]
  )

  const closeTabFolder = useCallback(
    (folderId: string) => {
      confirmBulkClose('folder', () => selectTabIds('folder', folderId), closeMany)
    },
    [closeMany, confirmBulkClose, selectTabIds]
  )

  const closeInDirection = useCallback(
    (itemId: string, direction: 'left' | 'right') => {
      confirmBulkClose(direction, () => selectTabIds(direction, itemId), closeMany)
    },
    [closeMany, confirmBulkClose, selectTabIds]
  )

  const closeToRight = useCallback(
    (itemId: string) => closeInDirection(itemId, 'right'),
    [closeInDirection]
  )
  const closeToLeft = useCallback(
    (itemId: string) => closeInDirection(itemId, 'left'),
    [closeInDirection]
  )

  return {
    closeGroup,
    closeAllEditorTabsInGroup,
    closeTabFolder,
    closeOthers,
    closeToRight,
    closeToLeft
  }
}
