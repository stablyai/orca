import { workerCloseDecision } from '@/lib/agent-session/resume/history/cli-chat-resume-worker-guard'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useCallback } from 'react'
import { useAppStore } from '../../../store/index'
import { captureWorkspaceEmptiedReaction } from '../../../lib/workspace/tabs/close/workspace-emptied-reaction'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { useBulkTabCloseConfirmation } from '../../terminal/tab-lifecycle/use-bulk-tab-close-confirmation'
import { displayedTabOrder } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import { directionalCloseIds } from './directional-close-ids'
import type { BulkTabCloseScope } from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { appStoreActions } from '@/store/actions'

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
    (scope: BulkTabCloseScope, itemId?: string, include?: (tab: Tab) => boolean): string[] => {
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
      if (!include || itemId === undefined || !tabs.some((tab) => tab.id === itemId)) {
        return []
      }
      if (scope === 'others') {
        return tabs
          .filter((tab) => tab.id !== itemId && !tab.isPinned && include(tab))
          .map((tab) => tab.id)
      }
      // Left and right of a tab as the bar draws them, with a bot's pinned Home first wherever it is stored.
      const byId = new Map(tabs.map((tab) => [tab.id, tab]))
      return directionalCloseIds(
        displayedTabOrder(group.tabOrder, tabs, worktreeId),
        tabs,
        itemId,
        scope
      ).filter((id) => include(byId.get(id)!))
    },
    [groupId, worktreeId]
  )

  const closeGroup = useCallback(() => {
    const whenEmptied = captureWorkspaceEmptiedReaction(worktreeId)
    const state = useAppStore.getState()
    const items = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
      (item) => item.groupId === groupId
    )
    if (
      items.some(
        (item) =>
          item.contentType === 'terminal' &&
          workerCloseDecision(state, item.entityId, undefined, item.executionHostId)
      )
    ) {
      toast.info(
        translate(
          'terminal.close.workerGroup',
          'This pane has a worker · close its tabs one at a time'
        ),
        { id: 'worker-group-close' }
      )
      return
    }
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
      confirmBulkClose('others', (include) => selectTabIds('others', itemId, include), closeMany)
    },
    [closeMany, confirmBulkClose, selectTabIds]
  )

  const closeInDirection = useCallback(
    (itemId: string, direction: 'left' | 'right') => {
      confirmBulkClose(direction, (include) => selectTabIds(direction, itemId, include), closeMany)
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

  return { closeGroup, closeAllEditorTabsInGroup, closeOthers, closeToRight, closeToLeft }
}
