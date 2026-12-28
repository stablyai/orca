import { useAppStore } from '@/store'
import {
  isCurrentStatusTarget,
  reportStatusFailure,
  saveWorkspaceStatusChanges
} from '../../workspace-status/save-workspace-status-changes'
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
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { getDragGroupHostHeaderKey, hostScopedDragGroupKey } from './groups'
import {
  collectDropWrites,
  dropWriteRows,
  uniqueDraggedKeys,
  type DraggedWorktreeCopies,
  type DropWriteRows
} from './dragged-worktree-copies'

function readManualOrderCatalog(scope: 'status' | 'reorder'): WorktreeManualOrderCatalog {
  const state = useAppStore.getState()
  return buildWorktreeManualOrderCatalog({
    worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    // Status drag groups only rank Git cards. A full reindex must not turn folder status writes into mixed edits.
    folderWorkspaces: scope === 'status' ? [] : selectFolderWorkspaces(state)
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
  if (draggedCopies?.some((row) => !isCurrentStatusTarget(row, state.getKnownWorktreeById))) {
    reportStatusFailure()
    return { rowsFor, worktreeIds: [] }
  }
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
    void saveWorkspaceStatusChanges(useAppStore.getState().updateWorktreesMeta, updates)
  }
}

export function moveWorktreeToStatus(
  context: WorktreeStatusMutationContext,
  worktreeId: string,
  status: WorkspaceStatus
): void {
  moveWorktreesToStatus(context, [worktreeId], status)
}

function sidebarStatusDropOrder(
  dropArgs: WorktreeStatusDropAtIndexArgs,
  draggedKeys: readonly string[],
  rowsFor: DropWriteRows
): ReturnType<typeof buildManualOrderUpdatesForGroupDrop> | null {
  const dragged = new Set(draggedKeys)
  const targetGroupKey = hostScopedDragGroupKey(
    getWorkspaceStatusGroupKey(dropArgs.status),
    dropArgs.sourceGroupKey ? getDragGroupHostHeaderKey(dropArgs.sourceGroupKey) : null
  )
  // Only the destination lane anchors the insertion. Unranked peers still sort by sortOrder.
  const groups = dropArgs.groups.map((group) =>
    group.key === targetGroupKey
      ? group
      : { ...group, worktreeIds: group.worktreeIds.filter((key) => dragged.has(key)) }
  )
  const keys = groups.flatMap((group) => group.worktreeIds)
  const ranks = new Map<string, number>()
  let previous = Infinity
  let reindex = false
  for (const key of keys) {
    const [row, duplicate] = rowsFor.orderByKey(key)
    if (!row || duplicate) {
      return null
    }
    const rank = row.manualOrder ?? row.sortOrder
    // Switching to Manual must preserve the visible order of the destination lane.
    if (!dragged.has(key)) {
      reindex ||= rank >= previous
      previous = rank
    }
    ranks.set(key, rank)
  }
  return buildManualOrderUpdatesForGroupDrop({
    groups,
    targetGroupKey,
    draggedIds: draggedKeys,
    dropIndex: dropArgs.dropIndex,
    now: Date.now(),
    rankByWorktreeId: reindex ? undefined : ranks,
    allWorktreeIds: keys
  })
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
  const order = sidebarStatusDropOrder(dropArgs, draggedKeys, selection.rowsFor)
  if (!order) {
    reportStatusFailure()
    return
  }
  const dragged = new Set(draggedKeys)
  // Never extend a lane reindex to an unselected host.
  const hosts = new Set(
    order.orderedIds
      .filter((key) => dragged.has(key))
      .map(getExecutionHostIdFromWorktreeHostIdentity)
  )
  for (const key of order.updates.keys()) {
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    if (!dragged.has(key) && (!host || !hosts.has(host))) {
      reportStatusFailure()
      return
    }
  }
  const updates = collectDropWrites({
    rowsFor: selection.rowsFor,
    statusIds: dropArgs.worktreeIds,
    status: dropArgs.status,
    workspaceStatuses,
    orderUpdatesByKey: order.updates
  })
  if (updates.length === 0) {
    return
  }
  // Why: the insertion line promises exact placement, so persist manual order on a cross-status drop.
  if (order.changed) {
    switchSortToManualAfterDrop()
  }
  void saveWorkspaceStatusChanges(useAppStore.getState().updateWorktreesMeta, updates)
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
  const manualOrderCatalog = readManualOrderCatalog('reorder')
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
  const manualOrderCatalog = readManualOrderCatalog('status')
  const result = buildWorkspaceKanbanSidebarDropUpdates({
    ...dropArgs,
    worktreeIds,
    rowsFor: selection.rowsFor,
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
  void saveWorkspaceStatusChanges(useAppStore.getState().updateWorktreesMeta, result.updates)
}
