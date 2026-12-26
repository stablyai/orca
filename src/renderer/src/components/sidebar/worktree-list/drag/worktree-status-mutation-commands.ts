import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'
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
  type DraggedWorktreeCopies,
  type DropWriteRows
} from './dragged-worktree-copies'

function readManualOrderCatalog(): WorktreeManualOrderCatalog {
  const state = useAppStore.getState()
  return buildWorktreeManualOrderCatalog({
    worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    folderWorkspaces: selectFolderWorkspaces(state)
  })
}

/** Keeps a drop off another paired host's column, including same-id twins, and warns on refusal. */
function takeHostStatusDropRows(
  worktreeIds: readonly string[],
  status: WorkspaceStatus,
  draggedCopies?: DraggedWorktreeCopies
): { rowsFor: DropWriteRows; worktreeIds: readonly string[] } {
  const state = useAppStore.getState()
  const rowsFor = dropWriteRows(state, draggedCopies)
  const allowed = (row: Worktree): boolean => isWorkspaceStatusAllowedOnHost(state, row, status)
  let refusedByHost = false
  const accepted: string[] = []
  for (const worktreeId of worktreeIds) {
    const rows = rowsFor.status(worktreeId)
    if (rows.some(allowed)) {
      accepted.push(worktreeId)
    }
    if (rows.some((row) => !allowed(row))) {
      refusedByHost = true
    }
  }
  if (refusedByHost) {
    const refused = accepted.length === 0
    toast.warning(
      translate(
        refused
          ? 'auto.components.sidebar.WorkspaceKanbanDrawer.statusDropRefused'
          : 'auto.components.sidebar.WorkspaceKanbanDrawer.statusDropPartiallyRefused',
        refused
          ? 'This status belongs to a different host.'
          : 'Some workspaces cannot use a status from another host.'
      )
    )
  }
  return {
    rowsFor: {
      status: (worktreeId) => rowsFor.status(worktreeId).filter(allowed),
      // Why unfiltered: a full reindex also re-ranks cards that stay in other lanes.
      orderByKey: rowsFor.orderByKey
    },
    worktreeIds: accepted
  }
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
  const selection = takeHostStatusDropRows(worktreeIds, status, draggedCopies)
  const updates = collectDropWrites({
    rowsFor: selection.rowsFor,
    statusIds: selection.worktreeIds,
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
  const selection = takeHostStatusDropRows([worktreeId], status)
  for (const row of selection.rowsFor.status(worktreeId)) {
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
  const { worktreeIds: requestedIds, status, draggedCopies } = requestedDrop
  const selection = takeHostStatusDropRows(requestedIds, status, draggedCopies)
  const worktreeIds = selection.worktreeIds
  if (worktreeIds.length === 0) {
    return
  }
  const dropArgs = { ...requestedDrop, worktreeIds }
  // Sidebar lanes key their cards by host identity: rank only the copies this drop writes.
  const draggedKeys = uniqueDraggedKeys(dropArgs.worktreeIds.flatMap(selection.rowsFor.status))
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
    rowsFor: selection.rowsFor,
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
  const { worktreeIds: requestedIds, status, draggedCopies } = dropArgs
  const selection = takeHostStatusDropRows(requestedIds, status, draggedCopies)
  const worktreeIds = selection.worktreeIds
  if (worktreeIds.length === 0) {
    return
  }
  const manualOrderCatalog = readManualOrderCatalog()
  const result = buildWorkspaceKanbanSidebarDropUpdates({
    ...dropArgs,
    worktreeIds,
    rowsFor: selection.rowsFor,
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
