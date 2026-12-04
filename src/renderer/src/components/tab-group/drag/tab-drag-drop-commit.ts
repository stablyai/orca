import type { RefObject } from 'react'
import type { DragEndEvent } from '@dnd-kit/core'
import { useAppStore } from '../../../store/index'
import { mirrorWebRuntimeTabMove } from '../../../runtime/web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { resolveTabInsertion } from './tab-insertion'
import { resolveSourceGroupRestoreOnDrop } from './tab-drag-preview-target'
import { getDragPointer } from './tab-drag-pointer'
import {
  resolveActivePaneColumnSplitTarget,
  type TabGroupPanelGeometrySnapshot
} from './tab-group-panel-split-target'
import {
  isPaneDropData,
  isTabClusterDropData,
  isTabDragData,
  type TabDragItemData
} from './tab-drag-data'
import { tabClusterMemberIds } from '../../../../../shared/workspace-layout/tab-groups/tab-cluster-runs'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  dropTabThroughLayoutOwner,
  reorderTabInGroup
} from '../../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { moveTabToGroup } from '../../tab-bar/pane-actions/tab-move-to-pane-column'

type AppState = ReturnType<typeof useAppStore.getState>

/** Commit splits/reorders/moves through the layout owner or window path, then finish or restore the drag snapshot. */
export function commitTabDragDrop({
  event,
  worktreeId,
  dragGeometryRef,
  dropUnifiedTab,
  finishDrag
}: {
  event: DragEndEvent
  worktreeId: string
  dragGeometryRef: RefObject<TabGroupPanelGeometrySnapshot | null>
  dropUnifiedTab: AppState['dropUnifiedTab']
  finishDrag: (restoreSnapshot: boolean, activeData?: TabDragItemData) => void
}): void {
  const activeData = event.active.data.current
  const overData = event.over?.data.current
  let shouldRestorePreDragActivation = true

  if (!isTabDragData(activeData) || activeData.worktreeId !== worktreeId) {
    finishDrag(true)
    return
  }

  const state = useAppStore.getState()
  const paneColumnSplit = resolveActivePaneColumnSplitTarget({
    event,
    groupsByWorktree: state.groupsByWorktree,
    layoutByWorktree: state.layoutByWorktree,
    worktreeId,
    getDragPointer,
    geometry: dragGeometryRef.current
  })
  if (paneColumnSplit) {
    // End the drag now; main’s answer draws the requested pane placement.
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      dropTabThroughLayoutOwner(worktreeId, {
        kind: 'split',
        tabId: activeData.unifiedTabId,
        groupId: paneColumnSplit.groupId,
        direction: paneColumnSplit.zone
      })
    ) {
      finishDrag(true)
      return
    }
    const moved = dropUnifiedTab(activeData.unifiedTabId, {
      groupId: paneColumnSplit.groupId,
      splitDirection: paneColumnSplit.zone
    })
    if (moved) {
      shouldRestorePreDragActivation = false
      mirrorWebRuntimeTabMove({
        kind: 'split',
        worktreeId,
        tabId: activeData.unifiedTabId,
        targetGroupId: paneColumnSplit.groupId,
        splitDirection: paneColumnSplit.zone
      })
    }
    finishDrag(
      shouldRestorePreDragActivation,
      resolveSourceGroupRestoreOnDrop(
        activeData,
        paneColumnSplit.groupId,
        shouldRestorePreDragActivation
      )
    )
    return
  }

  if (!event.over) {
    finishDrag(true)
    return
  }

  if (isTabClusterDropData(overData)) {
    const targetGroup = (state.groupsByWorktree[worktreeId] ?? []).find(
      (group) => group.id === overData.groupId
    )
    const targetTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
    const activeTab = targetTabs.find((tab) => tab.id === activeData.unifiedTabId)
    if (activeTab?.isPinned) {
      finishDrag(true)
      return
    }
    const members = targetGroup
      ? tabClusterMemberIds(targetGroup.tabOrder, targetTabs, overData.clusterId)
      : []
    if (!targetGroup || overData.worktreeId !== worktreeId || members.length === 0) {
      finishDrag(true)
      return
    }
    if (activeData.groupId !== targetGroup.id) {
      const moved = moveTabToGroup(
        {
          worktreeId,
          unifiedTabId: activeData.unifiedTabId,
          groupId: targetGroup.id,
          index: targetGroup.tabOrder.indexOf(members.at(-1)!) + 1
        },
        dropUnifiedTab
      )
      if (!moved) {
        finishDrag(true)
        return
      }
      // A window-owned move is answered before this command reaches main; both address the tab by id.
      useAppStore.getState().setTabCluster(activeData.unifiedTabId, overData.cluster)
      finishDrag(moved !== 'moved', activeData)
      return
    }
    // Same pane: joining relocates the tab after the run's last member.
    useAppStore.getState().setTabCluster(activeData.unifiedTabId, overData.cluster)
    finishDrag(true)
    return
  }

  if (isTabDragData(overData)) {
    if (activeData.unifiedTabId === overData.unifiedTabId) {
      finishDrag(true)
      return
    }

    const groups = state.groupsByWorktree[worktreeId] ?? []
    const targetGroup = groups.find((group) => group.id === overData.groupId)
    if (!targetGroup) {
      finishDrag(true)
      return
    }

    // Recompute insertion side at drop so the destination matches the drawn bar without stale closure state.
    const insertion = resolveTabInsertion(event, isTabDragData, getDragPointer)
    if (!insertion) {
      finishDrag(true)
      return
    }

    const overIndex = targetGroup.tabOrder.indexOf(overData.unifiedTabId)
    const rawInsertIndex = overIndex + (insertion.side === 'right' ? 1 : 0)

    if (activeData.groupId === overData.groupId) {
      const oldIndex = targetGroup.tabOrder.indexOf(activeData.unifiedTabId)
      // Adjust forward insertion after removing the source tab so the target slot does not shift left.
      const nextIndex = oldIndex < rawInsertIndex ? rawInsertIndex - 1 : rawInsertIndex
      if (oldIndex !== -1 && oldIndex !== nextIndex) {
        const nextOrder = targetGroup.tabOrder.filter((id) => id !== activeData.unifiedTabId)
        nextOrder.splice(nextIndex, 0, activeData.unifiedTabId)
        if (
          reorderTabInGroup(worktreeId, {
            kind: 'reorder',
            tabId: activeData.unifiedTabId,
            groupId: overData.groupId,
            tabOrder: nextOrder
          })
        ) {
          finishDrag(true)
          return
        }
      }
    } else {
      const moved = moveTabToGroup(
        {
          worktreeId,
          unifiedTabId: activeData.unifiedTabId,
          groupId: overData.groupId,
          index: overIndex === -1 ? targetGroup.tabOrder.length : rawInsertIndex
        },
        dropUnifiedTab
      )
      if (moved === 'owner') {
        finishDrag(true)
        return
      }
      if (moved) {
        shouldRestorePreDragActivation = false
      }
    }

    finishDrag(
      shouldRestorePreDragActivation,
      resolveSourceGroupRestoreOnDrop(activeData, overData.groupId, shouldRestorePreDragActivation)
    )
    return
  }

  if (isPaneDropData(overData)) {
    if (activeData.groupId !== overData.groupId) {
      const moved = moveTabToGroup(
        {
          worktreeId,
          unifiedTabId: activeData.unifiedTabId,
          groupId: overData.groupId
        },
        dropUnifiedTab
      )
      if (moved === 'owner') {
        finishDrag(true)
        return
      }
      if (moved) {
        shouldRestorePreDragActivation = false
      }
    }
  }

  finishDrag(
    shouldRestorePreDragActivation,
    isPaneDropData(overData)
      ? resolveSourceGroupRestoreOnDrop(
          activeData,
          overData.groupId,
          shouldRestorePreDragActivation
        )
      : undefined
  )
}
