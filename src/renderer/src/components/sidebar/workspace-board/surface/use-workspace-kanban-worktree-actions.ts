import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { saveWorkspaceStatusChanges } from '../../workspace-status/save-workspace-status-changes'
import { getWorkspaceStatus } from '../../../../../../shared/workspace/status/workspace-statuses'
import { switchSortToManualAfterDrop } from '../../worktree-list/listing/manual-sort-switch-toast'
import { resolveFullLaneDropIndex } from '../drag/workspace-kanban-filtered-drop-index'
import {
  buildManualOrderUpdatesForGroupDrop,
  shouldWriteManualOrderForGroupDrop,
  type WorktreeDragGroup
} from '../../worktree-list/drag/worktree-manual-order'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'
import type { WorktreeMetaBatchUpdate } from '../../../../store/slices/worktrees/metadata/worktree-meta-update-options'
import type { WorktreeManualOrderCatalog } from '../../worktree-list/drag/worktree-manual-order-catalog'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

type LaneView = { items: readonly Worktree[] }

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
        return worktree ? [getWorkspaceStatus(worktree, args.workspaceStatuses)] : []
      }),
    [args.workspaceStatuses, args.worktreeByKey]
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
  const saveStatuses = useCallback(
    async (updates: WorktreeMetaBatchUpdate[], status: WorkspaceStatus) => {
      const saved = await saveWorkspaceStatusChanges(args.updateWorktreesMeta, updates)
      const state = useAppStore.getState()
      const keys = saved.flatMap(({ worktreeId, executionHostId }) => {
        const current = state.getKnownWorktreeById(worktreeId, executionHostId)
        return current?.workspaceStatus === status ? [getWorktreeHostIdentity(current)] : []
      })
      if (keys.length) {
        args.maybeSyncTaskStatuses(keys, status)
      }
    },
    [args]
  )
  const moveWorktreeToStatus = useCallback(
    (worktreeId: string, status: WorkspaceStatus) => {
      const current = args.worktreeById.get(worktreeId)
      if (!current || getWorkspaceStatus(current, args.workspaceStatuses) === status) {
        return
      }
      recordInteraction()
      void saveStatuses(
        [
          {
            worktreeId,
            updates: { workspaceStatus: status },
            executionHostId: current.hostId ?? 'local'
          }
        ],
        status
      )
    },
    [args, saveStatuses]
  )
  const moveWorktreesToStatus = useCallback(
    (worktreeKeys: readonly string[], status: WorkspaceStatus) => {
      const updates: WorktreeMetaBatchUpdate[] = []
      for (const key of worktreeKeys) {
        const current = args.worktreeByKey.get(key)
        if (!current || getWorkspaceStatus(current, args.workspaceStatuses) === status) {
          continue
        }
        updates.push({
          worktreeId: current.id,
          updates: { workspaceStatus: status },
          executionHostId: current.hostId ?? 'local'
        })
      }
      if (updates.length === 0) {
        return
      }
      recordInteraction()
      void saveStatuses(updates, status)
    },
    [args, saveStatuses]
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
      for (const current of rows) {
        const next: Partial<WorktreeMeta> = {}
        if (getWorkspaceStatus(current, args.workspaceStatuses) !== drop.status) {
          next.workspaceStatus = drop.status
        }
        updatesByKey.set(getWorktreeHostIdentity(current), {
          worktreeId: current.id,
          updates: next,
          executionHostId: current.hostId ?? 'local'
        })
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
      void saveStatuses(changed, drop.status)
    },
    [args, saveStatuses, shouldWriteDropManualOrder]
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
      void args.updateWorktreeMeta(
        worktreeId,
        { isPinned: true },
        { executionHostId: current.hostId ?? 'local' }
      )
    },
    [args]
  )
  const pinWorktrees = useCallback(
    (worktreeIds: readonly string[]) => {
      const updates: WorktreeMetaBatchUpdate[] = []
      for (const worktreeId of worktreeIds) {
        const current = args.worktreeById.get(worktreeId)
        if (current && !current.isPinned) {
          updates.push({
            worktreeId,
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
  return {
    dropPointerDraggedWorktreesInStatus,
    dropWorktreesAtEndOfStatus,
    moveWorktreeToStatus,
    moveWorktreesToStatus,
    pinWorktree,
    pinWorktrees,
    shouldWriteDropManualOrder
  }
}
