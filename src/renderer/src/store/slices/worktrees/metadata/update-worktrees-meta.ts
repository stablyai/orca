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
import { withPendingSidebarRowWrites } from '@/components/sidebar/sidebar-feed/sidebar-pending-layer'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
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
  const update: WorktreeSlice['updateWorktreesMeta'] = async (updates) => {
    if (updates.length === 0) {
      return
    }

    const gitWorktreeUpdates: WorktreeMetaBatchUpdate[] = []
    const folderWorkspaceUpdates: {
      folderWorkspaceId: string
      updates: ReturnType<typeof getFolderWorkspaceMetaUpdates>
      executionHostId?: ExecutionHostId
    }[] = []
    const folderRankByIdentity = new Map<string, number>()
    for (const entry of updates) {
      const scope = parseWorkspaceKey(entry.worktreeId)
      if (scope?.type === 'folder') {
        const folderUpdates = getFolderWorkspaceMetaUpdates(entry.updates)
        if (Object.keys(folderUpdates).length > 0) {
          folderWorkspaceUpdates.push({
            folderWorkspaceId: scope.folderWorkspaceId,
            updates: folderUpdates,
            // The catalog knows a sole copy's host even when its row names none; twins need the row's.
            executionHostId:
              findKnownWorktreeById(get(), entry.worktreeId)?.hostId ?? entry.executionHostId
          })
        }
        if (folderUpdates.manualOrder !== undefined) {
          folderRankByIdentity.set(
            composeWorktreeHostIdentity(entry.executionHostId, entry.worktreeId),
            folderUpdates.manualOrder
          )
        }
      } else {
        gitWorktreeUpdates.push(entry)
      }
    }

    if (folderRankByIdentity.size > 0) {
      // Only the rank: updateFolderWorkspace reads the row's saved links as its merge base.
      set((s) => ({
        folderWorkspaces: selectFolderWorkspaces(s).map((workspace) => {
          const manualOrder = folderRankByIdentity.get(getFolderWorkspaceHostIdentity(workspace))
          return manualOrder === undefined ? workspace : { ...workspace, manualOrder }
        })
      }))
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
  return (updates) =>
    withPendingSidebarRowWrites(
      () =>
        updates.map((entry) => ({
          ...entry,
          executionHostId:
            entry.executionHostId ?? findKnownWorktreeById(get(), entry.worktreeId)?.hostId
        })),
      () => update(updates)
    )
}
