import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { toastFailedWorkspaceChange } from '@/store/slices/worktrees/metadata/workspace-change-not-saved-toast'
import { toast } from 'sonner'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import { switchSortToManualAfterDrop } from '../../worktree-list/listing/manual-sort-switch-toast'
import { resolveFullLaneDropIndex } from '../drag/workspace-kanban-filtered-drop-index'
import { shownBoardLane } from '../drag/workspace-kanban-sidebar-drop'
import {
  buildManualOrderUpdatesForGroupDrop,
  shouldWriteManualOrderForGroupDrop,
  type WorktreeDragGroup
} from '../../worktree-list/drag/worktree-manual-order'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import type { WorktreeMetaBatchUpdate } from '../../../../store/slices/worktrees/metadata/worktree-meta-update-options'
import type { WorktreeManualOrderCatalog } from '../../worktree-list/drag/worktree-manual-order-catalog'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'

type LaneView = { items: readonly Worktree[] }

type StatusMoveEntry = { hostKey: string; entry: WorktreeMetaBatchUpdate }

function buildStatusMoveEntries(
  worktreeKeys: readonly string[],
  worktreeByKey: ReadonlyMap<string, Worktree>,
  workspaceStatuses: readonly WorkspaceStatusDefinition[],
  status: WorkspaceStatus
): StatusMoveEntry[] {
  const entries: StatusMoveEntry[] = []
  for (const key of worktreeKeys) {
    const current = worktreeByKey.get(key)
    if (!current || getWorkspaceStatus(current, workspaceStatuses) === status) {
      continue
    }
    entries.push({
      hostKey: key,
      entry: {
        worktreeId: current.id,
        updates: { workspaceStatus: status },
        executionHostId: current.hostId ?? 'local'
      }
    })
  }
  return entries
}

function syncSucceededStatusUpdates(
  maybeSyncTaskStatuses: (worktreeKeys: readonly string[], status: WorkspaceStatus) => void,
  entries: readonly StatusMoveEntry[],
  succeeded: readonly WorktreeMetaBatchUpdate[],
  status: WorkspaceStatus
): void {
  const succeededKeys = new Set(
    succeeded
      .filter((item) => item.updates.workspaceStatus === status)
      .map((item) => composeWorktreeHostIdentity(item.executionHostId, item.worktreeId))
  )
  if (succeededKeys.size === 0) {
    return
  }
  const keysToSync = entries
    .filter(({ entry }) =>
      succeededKeys.has(composeWorktreeHostIdentity(entry.executionHostId, entry.worktreeId))
    )
    .map(({ hostKey }) => hostKey)
  if (keysToSync.length > 0) {
    maybeSyncTaskStatuses(keysToSync, status)
  }
}

export function useWorkspaceKanbanWorktreeActions(args: {
  boardDragGroups: readonly WorktreeDragGroup[]
  laneFullWorktreeIds: ReadonlyMap<string, readonly string[]>
  laneViews: ReadonlyMap<string, LaneView>
  /** Host identities of the cards whose status changed. */
  maybeSyncTaskStatuses: (worktreeKeys: readonly string[], status: WorkspaceStatus) => void
  sortBy: ReturnType<typeof useAppStore.getState>['sortBy']
  updateWorktreeMeta: ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']
  updateWorktreesMeta: ReturnType<typeof useAppStore.getState>['updateWorktreesMeta']
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  worktreeById: ReadonlyMap<string, Worktree>
  /** Every card by host identity; lanes, drops and manual ranks use these keys. */
  worktreeByKey: ReadonlyMap<string, Worktree>
  manualOrderCatalog: WorktreeManualOrderCatalog
  worktreesByStatus: ReadonlyMap<string, readonly Worktree[]>
}) {
  const recordInteraction = (): void => {
    useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
  }
  const getSourceStatusKeys = useCallback(
    (worktreeKeys: readonly string[]): WorkspaceStatus[] =>
      worktreeKeys.flatMap((key) => {
        const worktree = args.worktreeByKey.get(key)
        return worktree
          ? [shownBoardLane(args.boardDragGroups, worktree, args.workspaceStatuses)]
          : []
      }),
    [args.boardDragGroups, args.workspaceStatuses, args.worktreeByKey]
  )
  const shouldWriteDropManualOrder = useCallback(
    (worktreeKeys: readonly string[], status: WorkspaceStatus): boolean =>
      shouldWriteManualOrderForGroupDrop({
        sortBy: args.sortBy,
        sourceGroupKeys: getSourceStatusKeys(worktreeKeys),
        targetGroupKey: status
      }),
    [args.sortBy, getSourceStatusKeys]
  )
  const moveWorktreeToStatus = useCallback(
    (worktreeId: string, status: WorkspaceStatus) => {
      const current = args.worktreeById.get(worktreeId)
      if (!current || getWorkspaceStatus(current, args.workspaceStatuses) === status) {
        return
      }
      recordInteraction()
      const worktreeKey = getWorktreeHostIdentity(current)
      const maybeSyncTaskStatuses = args.maybeSyncTaskStatuses
      void args
        .updateWorktreeMeta(
          worktreeId,
          { workspaceStatus: status },
          { executionHostId: current.hostId ?? 'local' }
        )
        .then((result) => {
          toastFailedWorkspaceChange(result)
          if (result.ok) {
            maybeSyncTaskStatuses([worktreeKey], status)
          }
        })
    },
    [args]
  )
  const moveWorktreesToStatus = useCallback(
    (worktreeKeys: readonly string[], status: WorkspaceStatus) => {
      const statusEntries = buildStatusMoveEntries(
        worktreeKeys,
        args.worktreeByKey,
        args.workspaceStatuses,
        status
      )
      if (statusEntries.length === 0) {
        return
      }
      recordInteraction()
      const maybeSyncTaskStatuses = args.maybeSyncTaskStatuses
      void args.updateWorktreesMeta(statusEntries.map(({ entry }) => entry)).then((result) => {
        syncSucceededStatusUpdates(maybeSyncTaskStatuses, statusEntries, result.succeeded, status)
      })
    },
    [args]
  )
  const dropWorktreesInStatus = useCallback(
    (drop: {
      worktreeKeys: readonly string[]
      status: WorkspaceStatus
      dropIndex: number
      writeManualOrder?: boolean
    }) => {
      // Cards that can't take this status (another paired host's column) aren't re-ranked either.
      const state = useAppStore.getState()
      const rows: Worktree[] = []
      let refusedByHost = false
      for (const key of drop.worktreeKeys) {
        const current = args.worktreeByKey.get(key)
        if (current && isWorkspaceStatusAllowedOnHost(state, current, drop.status)) {
          rows.push(current)
        } else if (current) {
          refusedByHost = true
        }
      }
      if (refusedByHost) {
        toast.warning(
          rows.length === 0
            ? translate(
                'auto.components.sidebar.WorkspaceKanbanDrawer.statusDropRefused',
                'This status belongs to a different host.'
              )
            : translate(
                'auto.components.sidebar.WorkspaceKanbanDrawer.statusDropPartiallyRefused',
                'Some workspaces cannot use a status from another host.'
              )
        )
      }
      if (rows.length === 0) {
        return
      }
      const worktreeKeys = rows.map(getWorktreeHostIdentity)
      const writeManualOrder =
        drop.writeManualOrder ?? shouldWriteDropManualOrder(worktreeKeys, drop.status)
      const order = writeManualOrder
        ? buildManualOrderUpdatesForGroupDrop({
            groups: args.boardDragGroups,
            targetGroupKey: drop.status,
            draggedIds: worktreeKeys,
            dropIndex: drop.dropIndex,
            now: Date.now(),
            rankByWorktreeId: args.manualOrderCatalog.rankByKey,
            allWorktreeIds: args.manualOrderCatalog.orderedKeys
          })
        : { changed: false, updates: new Map<string, { manualOrder: number }>() }
      const updatesByKey = new Map<string, WorktreeMetaBatchUpdate>()
      const statusEntries: StatusMoveEntry[] = []
      for (const current of rows) {
        const hostKey = getWorktreeHostIdentity(current)
        const next: Partial<WorktreeMeta> = {}
        // A nested card dropped in the lane it is shown in keeps its own saved status.
        const statusChanged =
          shownBoardLane(args.boardDragGroups, current, args.workspaceStatuses) !== drop.status
        if (statusChanged) {
          next.workspaceStatus = drop.status
        }
        const entry: WorktreeMetaBatchUpdate = {
          worktreeId: current.id,
          updates: next,
          executionHostId: current.hostId ?? 'local'
        }
        updatesByKey.set(hostKey, entry)
        if (statusChanged) {
          statusEntries.push({ hostKey, entry })
        }
      }
      for (const [key, manualOrder] of order.updates) {
        const entry = updatesByKey.get(key)
        if (entry) {
          entry.updates = { ...entry.updates, ...manualOrder }
          continue
        }
        const current = args.worktreeByKey.get(key)
        if (current) {
          updatesByKey.set(key, {
            worktreeId: current.id,
            updates: manualOrder,
            executionHostId: current.hostId ?? 'local'
          })
        }
      }
      const changed = [...updatesByKey.values()].filter(
        (entry) => Object.keys(entry.updates).length > 0
      )
      if (changed.length === 0) {
        return
      }
      if (writeManualOrder && order.changed) {
        switchSortToManualAfterDrop()
      }
      recordInteraction()
      const maybeSyncTaskStatuses = args.maybeSyncTaskStatuses
      void args.updateWorktreesMeta(changed).then((result) => {
        syncSucceededStatusUpdates(
          maybeSyncTaskStatuses,
          statusEntries,
          result.succeeded,
          drop.status
        )
      })
    },
    [args, shouldWriteDropManualOrder]
  )
  const dropPointerDraggedWorktreesInStatus = useCallback(
    (drop: { worktreeKeys: readonly string[]; status: WorkspaceStatus; dropIndex: number }) => {
      dropWorktreesInStatus({
        ...drop,
        dropIndex: resolveFullLaneDropIndex({
          fullLaneIds: args.laneFullWorktreeIds.get(drop.status) ?? [],
          renderedIds: (args.laneViews.get(drop.status)?.items ?? []).map(getWorktreeHostIdentity),
          filteredDropIndex: drop.dropIndex
        })
      })
    },
    [args.laneFullWorktreeIds, args.laneViews, dropWorktreesInStatus]
  )
  const dropWorktreesAtEndOfStatus = useCallback(
    (worktreeIds: readonly string[], status: WorkspaceStatus) => {
      // These drops carry bare ids, so only an id one host owns can name its card.
      const worktreeKeys = worktreeIds.flatMap((worktreeId) => {
        const current = args.worktreeById.get(worktreeId)
        return current ? [getWorktreeHostIdentity(current)] : []
      })
      dropWorktreesInStatus({
        worktreeKeys,
        status,
        dropIndex: args.worktreesByStatus.get(status)?.length ?? 0,
        writeManualOrder: args.sortBy === 'manual'
      })
    },
    [args.sortBy, args.worktreeById, args.worktreesByStatus, dropWorktreesInStatus]
  )
  const pinWorktree = useCallback(
    (worktreeId: string) => {
      const current = args.worktreeById.get(worktreeId)
      if (!current || current.isPinned) {
        return
      }
      void args
        .updateWorktreeMeta(
          worktreeId,
          { isPinned: true },
          { executionHostId: current.hostId ?? 'local' }
        )
        .then(toastFailedWorkspaceChange)
    },
    [args]
  )
  const pinWorktreesByKey = useCallback(
    (worktreeKeys: readonly string[]) => {
      const updates: WorktreeMetaBatchUpdate[] = []
      for (const key of worktreeKeys) {
        const current = args.worktreeByKey.get(key)
        if (current && !current.isPinned) {
          updates.push({
            worktreeId: current.id,
            updates: { isPinned: true },
            executionHostId: current.hostId ?? 'local'
          })
        }
      }
      if (updates.length > 0) {
        recordInteraction()
        void args.updateWorktreesMeta(updates)
      }
    },
    [args]
  )
  const pinWorktrees = useCallback(
    (worktreeIds: readonly string[]) => {
      // These drops carry bare ids, so only an id one host owns can name its card.
      const worktreeKeys = worktreeIds.flatMap((worktreeId) => {
        const current = args.worktreeById.get(worktreeId)
        return current ? [getWorktreeHostIdentity(current)] : []
      })
      pinWorktreesByKey(worktreeKeys)
    },
    [args.worktreeById, pinWorktreesByKey]
  )
  return {
    dropPointerDraggedWorktreesInStatus,
    dropWorktreesAtEndOfStatus,
    moveWorktreeToStatus,
    moveWorktreesToStatus,
    pinWorktree,
    pinWorktrees,
    pinWorktreesByKey,
    shouldWriteDropManualOrder
  }
}
