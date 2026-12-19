import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeSliceSet } from '../listing/worktree-slice-types'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'
import type { CreateWorktreeResult } from '../../../../../../shared/worktree/create-types'
import {
  getProjectHostSetupForRepoHost,
  repoHostId,
  withRepoHostOwnership,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '../listing/worktree-host-ownership'
import { lineageStoreKeyOfRow } from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'

/** Folds a fresh create result into the worktree, lineage and base-status maps. */
export function applyCreatedWorktree(
  set: WorktreeSliceSet,
  repoId: string,
  result: CreateWorktreeResult,
  executionHostId?: ExecutionHostId
): CreateWorktreeResult['worktree'] {
  let adoptedWorktree = result.worktree
  // Why: worktrees.onChanged can add this worktree before this callback runs; appending blindly would duplicate it (React key clash).
  set((s) => {
    const hostId = executionHostId ?? repoHostId(s, repoId)
    const createdWorktree = withRepoHostOwnership(
      result.worktree,
      hostId,
      getProjectHostSetupForRepoHost(s, repoId, hostId)
    )
    adoptedWorktree = createdWorktree
    const current = s.worktreesByRepo[repoId] ?? []
    // Why host-scoped: a same-id twin on another host must neither absorb nor lend its stamp.
    const matchOptions = worktreeHostMatchOptions(s, repoId, hostId)
    const nextWorktrees: typeof current = []
    let merged = false
    for (const worktree of current) {
      const sameCopy =
        worktree.id === createdWorktree.id && worktreeMatchesHost(worktree, hostId, matchOptions)
      nextWorktrees.push(sameCopy ? { ...worktree, ...createdWorktree } : worktree)
      merged ||= sameCopy
    }
    if (!merged) {
      nextWorktrees.push(createdWorktree)
    }
    const crossStoreKey = result.crossStoreLineage
      ? lineageStoreKeyOfRow({ id: result.worktree.id, hostId })
      : undefined
    return {
      // Why: a listing scanned before this create must not be applied after it.
      ...appliedWorktreeCatalogVersionPatch(s, repoId, hostId, result.catalogVersion),
      worktreesByRepo: replaceRecordEntries(s.worktreesByRepo, [[repoId, nextWorktrees]]),
      ...(result.workspaceLineage
        ? {
            workspaceLineageByChildKey: {
              ...s.workspaceLineageByChildKey,
              [result.workspaceLineage.childWorkspaceKey]: result.workspaceLineage
            }
          }
        : {}),
      // The child's store saved a parent on another machine; nest it before the next lineage list.
      ...(result.crossStoreLineage && crossStoreKey !== undefined
        ? {
            crossStoreLineageByStoreKey: {
              ...s.crossStoreLineageByStoreKey,
              [crossStoreKey]: {
                ...s.crossStoreLineageByStoreKey[crossStoreKey],
                [result.crossStoreLineage.childWorkspaceKey]: result.crossStoreLineage
              }
            }
          }
        : {}),
      ...(result.lineage
        ? {
            worktreeLineageById: {
              ...s.worktreeLineageById,
              [result.lineage.worktreeId]: result.lineage
            }
          }
        : {}),
      ...(result.initialBaseStatus
        ? {
            baseStatusByWorktreeId: {
              ...s.baseStatusByWorktreeId,
              [result.worktree.id]:
                s.baseStatusByWorktreeId[result.worktree.id] ?? result.initialBaseStatus
            }
          }
        : {}),
      sortEpoch: s.sortEpoch + 1
    }
  })
  return adoptedWorktree
}
