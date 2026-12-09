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
import { isPaneDropData, isTabDragData, type TabDragItemData } from './tab-drag-data'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  dropTabThroughLayoutOwner,
  reorderTabInGroup
} from '../../../runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { moveTabToGroup } from '../../tab-bar/pane-actions/tab-move-to-pane-column'
import { displayedTabOrder } from '../../bots/bot-home-tab-order'
import {
  reorderWithinDisplayedOrder,
  storedIndexForDisplayedDrop
} from './tab-drop-displayed-order'
import { tabDropCrossesFloatingPanel } from './tab-drag-floating-scope'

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

  const overGroupId = isTabDragData(overData) || isPaneDropData(overData) ? overData.groupId : null
  if (
    overGroupId &&
    tabDropCrossesFloatingPanel({
      groups: state.groupsByWorktree[worktreeId],
      worktreeId,
      sourceGroupId: activeData.groupId,
      targetGroupId: overGroupId,
      pointer: getDragPointer(event)
    })
  ) {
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

    // The bar draws a bot's Home first wherever it is stored, so the drop index follows what is drawn.
    const displayedOrder = displayedTabOrder(
      targetGroup.tabOrder,
      (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
        (tab) => tab.groupId === targetGroup.id
      ),
      worktreeId
    )

    if (activeData.groupId === overData.groupId) {
      const nextOrder = reorderWithinDisplayedOrder(
        displayedOrder,
        activeData.unifiedTabId,
        overData.unifiedTabId,
        insertion.side
      )
      if (nextOrder) {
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
          index: storedIndexForDisplayedDrop(
            targetGroup.tabOrder,
            displayedOrder,
            overData.unifiedTabId,
            insertion.side
          )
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
