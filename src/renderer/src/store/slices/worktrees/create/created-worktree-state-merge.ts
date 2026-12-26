import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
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
import { worktreeIdentityKey } from '../../../../../../shared/worktree/id'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import type { AppStoreSet } from '../../../types'

/** Folds a fresh create result into the worktree, lineage and base-status maps. */
export function applyCreatedWorktree(
  set: AppStoreSet,
  repoId: string,
  result: CreateWorktreeResult,
  executionHostId?: ExecutionHostId,
  onCompanionOrderDrift?: () => void
): CreateWorktreeResult['worktree'] {
  let adoptedWorktree = result.worktree
  let companionOrderDrifted = false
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
    const companionUpdates =
      result.companionManualOrderUpdates && result.companionManualOrderUpdates.length > 0
        ? new Map(
            result.companionManualOrderUpdates.map((update) => [
              worktreeIdentityKey(update.worktreeId),
              update
            ])
          )
        : undefined
    // If the user reordered any affected row while creation waited on setup/startup, keep the
    // newer renderer order and reconcile from the host instead of overwriting with stale ranks.
    let shouldApplyCompanions = Boolean(companionUpdates)
    if (companionUpdates) {
      for (const worktree of current) {
        if (!worktreeMatchesHost(worktree, hostId, matchOptions)) {
          continue
        }
        const update = companionUpdates.get(worktreeIdentityKey(worktree.id))
        if (!update) {
          continue
        }
        if (
          update.previousManualOrder !== undefined &&
          (worktree.manualOrder ?? null) !== update.previousManualOrder &&
          worktree.manualOrder !== update.manualOrder
        ) {
          shouldApplyCompanions = false
          companionOrderDrifted = true
          break
        }
      }
    }
    const nextWorktrees: typeof current = []
    let merged = false
    for (const worktree of current) {
      const matchesHost = worktreeMatchesHost(worktree, hostId, matchOptions)
      const sameCopy = worktree.id === createdWorktree.id && matchesHost
      if (sameCopy) {
        nextWorktrees.push({ ...worktree, ...createdWorktree })
        merged = true
        continue
      }
      const companionRank =
        shouldApplyCompanions && matchesHost && companionUpdates
          ? companionUpdates.get(worktreeIdentityKey(worktree.id))?.manualOrder
          : undefined
      nextWorktrees.push(
        companionRank !== undefined ? { ...worktree, manualOrder: companionRank } : worktree
      )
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
  if (companionOrderDrifted) {
    onCompanionOrderDrift?.()
  }
  return adoptedWorktree
}
