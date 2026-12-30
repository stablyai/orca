import type { WorktreeWithLineage } from '../../../../../../shared/rpc-contract/workspaces/worktree-rpc-results'
import { tryRuntimeTargetForWorktreeOwner } from './worktree-owner-target'
import { warnAmbiguousOwnerOnce } from '@/lib/workspace/ownership/ambiguous-owner-warning'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AppState, AppStoreGet } from '../../../types'
import { worktreeHostMatchOptions, worktreeMatchesHost } from './worktree-host-ownership'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { isRuntimeSelectorNotFoundError } from './runtime-worktree-rpc-errors'
import { persistWorktreeMeta } from '../metadata/worktree-meta-persist'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'

/** A delayed parent reply must not undo newer rank, pin or status edits to this row. */
export function mergeRemoteWorktreeLineage(
  state: Pick<AppState, 'repos' | 'worktreesByRepo'>,
  updatedWorktree: WorktreeWithLineage,
  hostId: ExecutionHostId
): Record<string, Worktree[]> {
  const repoId = getRepoIdFromWorktreeId(updatedWorktree.id)
  const current = selectWorktreesByRepo(state)[repoId]
  if (!current) {
    return selectWorktreesByRepo(state)
  }
  const options = worktreeHostMatchOptions(state, repoId, hostId)
  return {
    ...selectWorktreesByRepo(state),
    [repoId]: current.map((worktree) => {
      if (
        worktree.id !== updatedWorktree.id ||
        !worktreeMatchesHost(worktree, hostId, options) ||
        (worktree.instanceId &&
          updatedWorktree.instanceId &&
          worktree.instanceId !== updatedWorktree.instanceId)
      ) {
        return worktree
      }
      return {
        ...worktree,
        instanceId: worktree.instanceId ?? updatedWorktree.instanceId,
        parentWorktreeId: updatedWorktree.lineage?.parentWorktreeId ?? null,
        lineage: updatedWorktree.lineage ?? null,
        workspaceLineage: updatedWorktree.workspaceLineage ?? null,
        botOwner: updatedWorktree.botOwner
      }
    })
  }
}

/** Resolves whether the owner kept the update. */
export async function persistPassiveWorktreeMetaForOwner(
  get: AppStoreGet,
  worktreeId: string,
  updates: Partial<WorktreeMeta>,
  errorLabel: string,
  executionHostId?: ExecutionHostId
): Promise<boolean> {
  const ownerTarget = tryRuntimeTargetForWorktreeOwner(get(), worktreeId, executionHostId)
  if (!ownerTarget) {
    warnAmbiguousOwnerOnce(worktreeId, errorLabel)
    return false
  }
  try {
    await persistWorktreeMeta(ownerTarget, worktreeId, updates)
    return true
  } catch (err) {
    if (!isRuntimeSelectorNotFoundError(err)) {
      console.error(`Failed to ${errorLabel}:`, err)
    }
    void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
    return false
  }
}
