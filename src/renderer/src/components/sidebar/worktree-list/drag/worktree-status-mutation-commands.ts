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
import { rankUpdatesForStatusDrop } from './status-drop-rank-updates'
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

export type WorktreeStatusMutationContext = {
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sortBy: SortBy
}

// Route every status/rank write through dropWriteRows because IDs repeat across hosts.
export function moveWorktreesToStatus(
  { workspaceStatuses }: WorktreeStatusMutationContext,
  worktreeIds: readonly string[],
  status: WorkspaceStatus,
  draggedCopies?: DraggedWorktreeCopies
): void {
  const updates = collectDropWrites({
    rowsFor: dropWriteRows(useAppStore.getState(), draggedCopies),
    statusIds: worktreeIds,
    status,
    workspaceStatuses,
    orderUpdatesByKey: new Map()
  })
  if (updates.length > 0) {
    void useAppStore.getState().updateWorktreesMeta(updates)
  }
}

export function moveWorktreeToStatus(
  { workspaceStatuses }: WorktreeStatusMutationContext,
  worktreeId: string,
  status: WorkspaceStatus
): void {
  const { updateWorktreeMeta } = useAppStore.getState()
  for (const row of dropWriteRows(useAppStore.getState(), undefined).status(worktreeId)) {
    if (getWorkspaceStatus(row, workspaceStatuses) !== status) {
      void updateWorktreeMeta(
        worktreeId,
        { workspaceStatus: status },
        { executionHostId: row.hostId ?? 'local' }
      )
    }
  }
}

export function moveWorktreesToStatusAtIndex(
  { workspaceStatuses }: WorktreeStatusMutationContext,
  requestedDrop: WorktreeStatusDropAtIndexArgs
): void {
  const rowsFor = dropWriteRows(useAppStore.getState(), requestedDrop.draggedCopies)
  const worktreeIds = idsAcceptingStatus(rowsFor, requestedDrop.worktreeIds, requestedDrop.status)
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
  const now = Date.now()
  const order = buildManualOrderUpdatesForGroupDrop({
    groups: dropArgs.groups,
    targetGroupKey,
    sourceGroupKey: dropArgs.sourceGroupKey,
    draggedIds: draggedKeys,
    dropIndex: dropArgs.dropIndex,
    now,
    rankByWorktreeId: manualOrderCatalog.rankByKey,
    allWorktreeIds: manualOrderCatalog.orderedKeys
  })
  const updates = collectDropWrites({
    rowsFor,
    statusIds: dropArgs.worktreeIds,
    status: dropArgs.status,
    workspaceStatuses,
    orderUpdatesByKey: rankUpdatesForStatusDrop({
      orderedIds: order.orderedIds,
      draggedIds: draggedKeys,
      targetGroupIds:
        dropArgs.groups.find((group) => group.key === targetGroupKey)?.worktreeIds ?? [],
      rankByWorktreeId: manualOrderCatalog.effectiveRankByKey,
      now,
      updates: order.updates
    })
  })
  if (updates.length === 0) {
    return
  }
  // Why: the insertion line promises exact placement, so persist manual order on a cross-status drop.
  if (order.changed) {
    switchSortToManualAfterDrop()
  }
  void useAppStore.getState().updateWorktreesMeta(updates)
}

export function pinWorktrees(
  worktreeIds: readonly string[],
  draggedCopies?: DraggedWorktreeCopies
): void {
  const rowsFor = dropWriteRows(useAppStore.getState(), draggedCopies)
  useAppStore.getState().setWorktreesPinnedAndReveal(worktreeIds.flatMap(rowsFor.status), true)
}

export function reorderWorktrees(
  { workspaceStatuses }: WorktreeStatusMutationContext,
  reorderArgs: WorktreeReorderArgs
): void {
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
  void useAppStore.getState().updateWorktreesMeta(updates)
}

export function shouldShowWorkspaceBoardDropIndicator(
  { workspaceStatuses, sortBy }: WorktreeStatusMutationContext,
  worktreeIds: readonly string[],
  status: WorkspaceStatus,
  draggedCopies?: DraggedWorktreeCopies
): boolean {
  const rowsFor = dropWriteRows(useAppStore.getState(), draggedCopies)
  return shouldWriteManualOrderForGroupDrop({
    sortBy,
    sourceGroupKeys: worktreeIds.flatMap((worktreeId) =>
      rowsFor.status(worktreeId).map((row) => getWorkspaceStatus(row, workspaceStatuses))
    ),
    targetGroupKey: status
  })
}

export function dropWorktreesOnWorkspaceBoard(
  { workspaceStatuses, sortBy }: WorktreeStatusMutationContext,
  dropArgs: WorktreeStatusDropAtIndexArgs
): void {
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
    rankByKey: manualOrderCatalog.rankByKey,
    effectiveRankByKey: manualOrderCatalog.effectiveRankByKey
  })
  if (result.updates.length === 0) {
    return
  }
  // Why: switch to Manual when the drop changes order so the placement stays visible.
  if (result.shouldSwitchToManual) {
    switchSortToManualAfterDrop()
  }
  useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
  void useAppStore.getState().updateWorktreesMeta(result.updates)
}
