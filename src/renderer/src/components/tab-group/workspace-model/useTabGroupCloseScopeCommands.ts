import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { captureWorkspaceEmptiedReaction } from '../../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { useBulkTabCloseConfirmation } from '../../terminal/tab-lifecycle/use-bulk-tab-close-confirmation'
import { displayedTabOrder } from '../../bots/bot-home-tab-order'
import { directionalCloseIds } from './directional-close-ids'
import type { BulkTabCloseScope } from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { closeTabsAfterConfirmation } from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { chatTabPaneIds } from '@/lib/workspace/tabs/chat-tab-layout'
import { readChatTabProjection } from '@/lib/workspace/tabs/chat-tab-layout-state'
import { useConfirmationDialog } from '../../dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'

function groupChatCloseProjection(worktreeId: string, groupId: string) {
  const tabs = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) => tab.groupId === groupId
  )
  const { rootByTabId, panesByRoot } = readChatTabProjection(worktreeId, tabs)
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const rootOf = (id: string): string => rootByTabId.get(id) ?? id
  const closable = (id: string): boolean =>
    tabById.has(id) && !tabById.get(id)?.isPinned && !tabById.get(rootOf(id))?.isPinned
  const paneIds = (id: string): string[] => {
    const pane = panesByRoot.get(id)
    return (pane ? chatTabPaneIds(pane) : [id]).filter(closable)
  }
  return { tabs, panesByRoot, rootOf, closable, paneIds }
}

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
  const closeEmptyGroup = useAppStore((state) => state.closeEmptyGroup)
  const confirmBulkClose = useBulkTabCloseConfirmation()
  const confirm = useConfirmationDialog()
  const selectTabIds = useCallback(
    (scope: BulkTabCloseScope, itemId?: string): string[] => {
      const state = useAppStore.getState()
      const group = (state.groupsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === groupId
      )
      if (!group) {
        return []
      }
      const { tabs, rootOf, closable, paneIds } = groupChatCloseProjection(worktreeId, groupId)
      if (scope === 'editors') {
        return tabs
          .filter((tab) => isEditorTabContentType(tab.contentType) && !tab.isPinned)
          .map((tab) => tab.id)
      }
      if (itemId === undefined || !tabs.some((tab) => tab.id === itemId)) {
        return []
      }
      if (scope === 'others') {
        const keep = rootOf(itemId)
        return tabs
          .filter((tab) => rootOf(tab.id) !== keep && closable(tab.id))
          .map((tab) => tab.id)
      }
      // Left and right of a tab as the bar draws them, with a bot's pinned Home first wherever it is stored.
      return directionalCloseIds(
        displayedTabOrder(group.tabOrder, tabs, worktreeId),
        tabs,
        rootOf(itemId),
        scope
      ).flatMap(paneIds)
    },
    [groupId, worktreeId]
  )

  const closeStripItem = useCallback(
    (id: string) => {
      const initial = groupChatCloseProjection(worktreeId, groupId)
      if (!initial.panesByRoot.has(id)) {
        closeItem(id)
        return
      }
      const selected = initial.paneIds(id)
      void closeTabsAfterConfirmation(
        () => selected.filter(groupChatCloseProjection(worktreeId, groupId).closable),
        () =>
          confirm({
            title: translate('components.native-chat.closeSplitTab.title', 'Close this chat tab?'),
            description: translate(
              'components.native-chat.closeSplitTab.description',
              'This closes each chat pane in the tab. Pinned chats stay open.'
            ),
            confirmLabel: translate('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab'),
            confirmVariant: 'destructive'
          }),
        closeMany
      )
    },
    [closeItem, closeMany, confirm, groupId, worktreeId]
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
    closeOthers,
    closeToRight,
    closeToLeft,
    closeStripItem
  }
}
