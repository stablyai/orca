import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition
} from '../../../../../../shared/worktree/types'
import '../../workspace-status/presentation/workspace-status'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '../../../../../../shared/workspace/status/workspace-statuses'
import {
  buildManualOrderUpdatesForGroupDrop,
  buildManualOrderUpdatesForVisibleGroups,
  shouldWriteManualOrderForGroupDrop
} from './worktree-manual-order'
import { buildWorkspaceKanbanSidebarDropUpdates } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { switchSortToManualAfterDrop } from '../listing/manual-sort-switch-toast'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import type { WorktreeReorderArgs, WorktreeStatusDropAtIndexArgs } from './drop-commit-context'
import {
  buildWorktreeManualOrderCatalog,
  type WorktreeManualOrderCatalog
} from './worktree-manual-order-catalog'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getDragGroupHostHeaderKey, hostScopedDragGroupKey } from './groups'
import {
  collectDropWrites,
  dropWriteRows,
  uniqueDraggedKeys,
  type DraggedWorktreeCopies
} from './dragged-worktree-copies'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

function readManualOrderCatalog(): WorktreeManualOrderCatalog {
  const state = useAppStore.getState()
  return buildWorktreeManualOrderCatalog({
    worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    folderWorkspaces: selectFolderWorkspaces(state)
  })
}

/** Drops cards that can't take this status (another paired host's column), so they aren't re-ranked either. */
function idsAcceptingStatus(
  rowsFor: ReturnType<typeof dropWriteRows>,
  worktreeIds: readonly string[],
  status: WorkspaceStatus
): readonly string[] {
  const state = useAppStore.getState()
  return worktreeIds.filter((worktreeId) =>
    rowsFor.status(worktreeId).some((row) => isWorkspaceStatusAllowedOnHost(state, row, status))
  )
}

// Route every status/rank write through dropWriteRows because IDs repeat across hosts.
export function useWorktreeStatusMutations(args: {
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sortBy: SortBy
}) {
  const { workspaceStatuses, sortBy } = args
  const { updateWorktreeMeta, updateWorktreesMeta, setWorktreesPinnedAndReveal } =
    getAppStoreState()

  const moveWorktreesToStatus = useCallback(
    (
      worktreeIds: readonly string[],
      status: WorkspaceStatus,
      draggedCopies?: DraggedWorktreeCopies
    ) => {
      const updates = collectDropWrites({
        rowsFor: dropWriteRows(useAppStore.getState(), draggedCopies),
        statusIds: worktreeIds,
        status,
        workspaceStatuses,
        orderUpdatesByKey: new Map()
      })
      if (updates.length > 0) {
        void updateWorktreesMeta(updates)
      }
    },
    [updateWorktreesMeta, workspaceStatuses]
  )

  const moveWorktreeToStatus = useCallback(
    (worktreeId: string, status: WorkspaceStatus) => {
      for (const row of dropWriteRows(useAppStore.getState(), undefined).status(worktreeId)) {
        if (getWorkspaceStatus(row, workspaceStatuses) !== status) {
          void updateWorktreeMeta(
            worktreeId,
            { workspaceStatus: status },
            { executionHostId: row.hostId ?? 'local' }
          )
        }
      }
    },
    [updateWorktreeMeta, workspaceStatuses]
  )

  const moveWorktreesToStatusAtIndex = useCallback(
    (requestedDrop: WorktreeStatusDropAtIndexArgs) => {
      const rowsFor = dropWriteRows(useAppStore.getState(), requestedDrop.draggedCopies)
      const worktreeIds = idsAcceptingStatus(
        rowsFor,
        requestedDrop.worktreeIds,
        requestedDrop.status
      )
      if (worktreeIds.length === 0) {
        return
      }
      const dropArgs = { ...requestedDrop, worktreeIds }
      // Sidebar lanes key their cards by host identity: rank only the copies this drop writes.
      const draggedKeys = uniqueDraggedKeys(dropArgs.worktreeIds.flatMap(rowsFor.status))
      const manualOrderCatalog = readManualOrderCatalog()
      const targetGroupKey = hostScopedDragGroupKey(
        getWorkspaceStatusGroupKey(dropArgs.status),
        dropArgs.sourceGroupKey ? getDragGroupHostHeaderKey(dropArgs.sourceGroupKey) : null
      )
      const order = buildManualOrderUpdatesForGroupDrop({
        groups: dropArgs.groups,
        targetGroupKey,
        draggedIds: draggedKeys,
        dropIndex: dropArgs.dropIndex,
        now: Date.now(),
        rankByWorktreeId: manualOrderCatalog.rankByKey,
        allWorktreeIds: manualOrderCatalog.orderedKeys
      })
      const dragged = new Set(draggedKeys)
      const updates = collectDropWrites({
        rowsFor,
        statusIds: dropArgs.worktreeIds,
        status: dropArgs.status,
        workspaceStatuses,
        orderUpdatesByKey: new Map([...order.updates].filter(([key]) => dragged.has(key)))
      })
      if (updates.length === 0) {
        return
      }
      // Why: the insertion line promises exact placement, so persist manual order on a cross-status drop.
      if (order.changed) {
        switchSortToManualAfterDrop()
      }
      void updateWorktreesMeta(updates)
    },
    [updateWorktreesMeta, workspaceStatuses]
  )

  const pinWorktrees = useCallback(
    (worktreeIds: readonly string[], draggedCopies?: DraggedWorktreeCopies) => {
      const rowsFor = dropWriteRows(useAppStore.getState(), draggedCopies)
      setWorktreesPinnedAndReveal(worktreeIds.flatMap(rowsFor.status), true)
    },
    [setWorktreesPinnedAndReveal]
  )

  const pinWorktree = useCallback(
    (worktreeId: string) => pinWorktrees([worktreeId]),
    [pinWorktrees]
  )

  const reorderWorktrees = useCallback(
    (reorderArgs: WorktreeReorderArgs) => {
      const manualOrderCatalog = readManualOrderCatalog()
      const result = buildManualOrderUpdatesForVisibleGroups({
        groups: reorderArgs.groups,
        sourceGroupKey: reorderArgs.sourceGroupKey,
        draggedIds: reorderArgs.draggedKeys,
        dropIndex: reorderArgs.dropIndex,
        now: Date.now(),
        rankByWorktreeId: manualOrderCatalog.rankByKey,
        allWorktreeIds: manualOrderCatalog.orderedKeys
      })
      const updates = collectDropWrites({
        rowsFor: dropWriteRows(useAppStore.getState(), reorderArgs.draggedCopies),
        statusIds: [],
        status: null,
        workspaceStatuses,
        orderUpdatesByKey: result.updates
      })
      if (updates.length === 0) {
        return
      }
      if (result.changed) {
        switchSortToManualAfterDrop()
      }
      void updateWorktreesMeta(updates)
    },
    [updateWorktreesMeta, workspaceStatuses]
  )

  const shouldShowWorkspaceBoardDropIndicator = useCallback(
    (
      worktreeIds: readonly string[],
      status: WorkspaceStatus,
      draggedCopies?: DraggedWorktreeCopies
    ) => {
      const rowsFor = dropWriteRows(useAppStore.getState(), draggedCopies)
      return shouldWriteManualOrderForGroupDrop({
        sortBy,
        sourceGroupKeys: worktreeIds.flatMap((worktreeId) =>
          rowsFor.status(worktreeId).map((row) => getWorkspaceStatus(row, workspaceStatuses))
        ),
        targetGroupKey: status
      })
    },
    [sortBy, workspaceStatuses]
  )

  const dropWorktreesOnWorkspaceBoard = useCallback(
    (dropArgs: WorktreeStatusDropAtIndexArgs) => {
      const rowsFor = dropWriteRows(useAppStore.getState(), dropArgs.draggedCopies)
      const worktreeIds = idsAcceptingStatus(rowsFor, dropArgs.worktreeIds, dropArgs.status)
      if (worktreeIds.length === 0) {
        return
      }
      const manualOrderCatalog = readManualOrderCatalog()
      const result = buildWorkspaceKanbanSidebarDropUpdates({
        ...dropArgs,
        worktreeIds,
        rowsFor,
        workspaceStatuses,
        sortBy,
        now: Date.now(),
        allWorktreeKeys: manualOrderCatalog.orderedKeys,
        rankByKey: manualOrderCatalog.rankByKey
      })
      if (result.updates.length === 0) {
        return
      }
      // Why: switch to Manual when the drop changes order so the placement stays visible.
      if (result.shouldSwitchToManual) {
        switchSortToManualAfterDrop()
      }
      useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
      void updateWorktreesMeta(result.updates)
    },
    [sortBy, updateWorktreesMeta, workspaceStatuses]
  )

  return {
    moveWorktreeToStatus,
    moveWorktreesToStatus,
    moveWorktreesToStatusAtIndex,
    pinWorktree,
    pinWorktrees,
    reorderWorktrees,
    shouldShowWorkspaceBoardDropIndicator,
    dropWorktreesOnWorkspaceBoard
  }
}
