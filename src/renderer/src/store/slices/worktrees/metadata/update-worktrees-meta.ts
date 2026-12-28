import type { WorktreeMetaBatchUpdate } from './worktree-meta-update-options'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { runtimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import { applyWorktreeUpdateBatch } from './worktree-meta-update-application'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  applyDetectedWorktreeUpdateBatch,
  findKnownWorktreeById,
  getFolderWorkspaceMetaUpdates
} from '../listing/detected-worktree-meta'
import { persistWorktreeMeta } from './worktree-meta-persist'
import { withPendingSidebarRowWrites } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

function getKnownOwnerHostIds(state: AppState, worktreeId: string): ExecutionHostId[] {
  const hostIds = new Set<ExecutionHostId>()
  for (const worktree of getIndexedWorktreesById(state.worktreesByRepo, worktreeId)) {
    const hostId = parseExecutionHostId(worktree.hostId)?.id
    if (hostId) {
      hostIds.add(hostId)
    }
  }
  return [...hostIds]
}
export function createUpdateWorktreesMeta(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['updateWorktreesMeta'] {
  const update = async (updates: readonly WorktreeMetaBatchUpdate[]) => {
    if (updates.length === 0) {
      return
    }

    const gitWorktreeUpdates: WorktreeMetaBatchUpdate[] = []
    const folderWorkspaceUpdates: {
      folderWorkspaceId: string
      executionHostId?: ExecutionHostId
      updates: ReturnType<typeof getFolderWorkspaceMetaUpdates>
    }[] = []
    for (const entry of updates) {
      const scope = parseWorkspaceKey(entry.worktreeId)
      if (scope?.type === 'folder') {
        const folderUpdates = getFolderWorkspaceMetaUpdates(entry.updates)
        if (Object.keys(folderUpdates).length > 0) {
          folderWorkspaceUpdates.push({
            folderWorkspaceId: scope.folderWorkspaceId,
            executionHostId: entry.executionHostId,
            updates: folderUpdates
          })
        }
      } else {
        gitWorktreeUpdates.push(entry)
      }
    }

    if (gitWorktreeUpdates.length > 0) {
      set((s) => {
        const nextWorktrees = applyWorktreeUpdateBatch(s.worktreesByRepo, gitWorktreeUpdates)
        const nextDetectedWorktrees = applyDetectedWorktreeUpdateBatch(
          s.detectedWorktreesByRepo,
          gitWorktreeUpdates
        )
        return nextWorktrees === s.worktreesByRepo &&
          nextDetectedWorktrees === s.detectedWorktreesByRepo
          ? s
          : {
              ...(nextWorktrees !== s.worktreesByRepo
                ? { worktreesByRepo: nextWorktrees, sortEpoch: s.sortEpoch + 1 }
                : {}),
              ...(nextDetectedWorktrees !== s.detectedWorktreesByRepo
                ? { detectedWorktreesByRepo: nextDetectedWorktrees }
                : {})
            }
      })
    }

    await Promise.all([
      ...folderWorkspaceUpdates.map(({ folderWorkspaceId, updates, executionHostId }) =>
        get().updateFolderWorkspace(folderWorkspaceId, updates, { executionHostId })
      ),
      ...gitWorktreeUpdates.map(async ({ worktreeId, updates, executionHostId }) => {
        try {
          const state = get()
          const ownerHostIds = executionHostId
            ? [executionHostId]
            : getKnownOwnerHostIds(state, worktreeId)
          await (ownerHostIds.length === 0
            ? persistWorktreeMeta(
                runtimeTargetForWorktreeOwner(state, worktreeId),
                worktreeId,
                updates
              )
            : Promise.all(
                ownerHostIds.map((hostId) => {
                  const worktree = getIndexedWorktreesById(state.worktreesByRepo, worktreeId).find(
                    (candidate) => candidate.hostId === hostId
                  )
                  return persistWorktreeMeta(
                    runtimeTargetForWorktreeOwner(state, worktreeId, hostId),
                    worktreeId,
                    updates,
                    hostId,
                    worktree?.identity?.key
                  )
                })
              ))
        } catch (err) {
          if (isRuntimeSelectorNotFoundError(err)) {
            void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
            return
          }
          console.error('Failed to update worktree meta:', err)
          void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
        }
      })
    ])
  }
  return async (entries) => {
    const updates = entries.filter((entry) => entry.updates.workspaceStatus === undefined)
    const statuses = entries.filter((entry) => entry.updates.workspaceStatus !== undefined)
    const batch = withPendingSidebarRowWrites(
      () =>
        updates.map((entry) => ({
          ...entry,
          executionHostId:
            entry.executionHostId ?? findKnownWorktreeById(get(), entry.worktreeId)?.hostId
        })),
      () => update(updates)
    )
    const saving = statuses.map(({ worktreeId, updates, executionHostId }) =>
      get().updateWorktreeMeta(worktreeId, updates, { executionHostId })
    )
    const [, results] = await Promise.all([batch, Promise.allSettled(saving)])
    return statuses.filter((_, index) => {
      const result = results[index]
      return result.status === 'fulfilled' && result.value.ok
    })
  }
}
