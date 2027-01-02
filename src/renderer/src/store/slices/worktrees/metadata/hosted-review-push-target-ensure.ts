import type { WorktreeSlice } from '../worktree-slice-contract'
import {
  getHostedReviewPushTargetLookup,
  hostedReviewPushTargetLookupsInFlight
} from './hosted-review-push-target'
import { isReviewLinkPersistencePending } from './worktree-meta-persist'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getActiveExecutionHostIdForWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { canonicalHostedReviewBranchIdentity } from '#shared/worktree/hosted-review/hosted-review-links'
import { belongsToAnotherBranch } from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createEnsureHostedReviewPushTarget(
  _set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['ensureHostedReviewPushTarget'] {
  return async (worktreeId) => {
    // Why: an ambiguous owner is a skip, not a crash — this runs as fire-and-forget background restoration.
    const ownerTarget = runtimeTargetForWorkspaceOwner(get(), { workspaceId: worktreeId })
    if (!ownerTarget) {
      return
    }
    const executionHostId = getActiveExecutionHostIdForWorktree(get(), worktreeId)
    const worktree = get().getKnownWorktreeById(worktreeId, executionHostId)
    if (!worktree || worktree.pushTarget || belongsToAnotherBranch(worktree, worktree.branch)) {
      return
    }
    const lookup = getHostedReviewPushTargetLookup(worktree)
    if (!lookup || hostedReviewPushTargetLookupsInFlight.has(lookup.key)) {
      return
    }
    const initiatingBranch = canonicalHostedReviewBranchIdentity(worktree.branch)
    hostedReviewPushTargetLookupsInFlight.add(lookup.key)
    try {
      const resolvedPushTarget = await lookup.resolve(ownerTarget)
      if (!resolvedPushTarget) {
        return
      }
      const current = get().getKnownWorktreeById(worktreeId, executionHostId)
      if (!current || current.pushTarget || belongsToAnotherBranch(current, current.branch)) {
        return
      }
      const currentLookup = getHostedReviewPushTargetLookup(current)
      if (currentLookup?.key !== lookup.key) {
        return
      }
      if (
        canonicalHostedReviewBranchIdentity(current.branch) !== initiatingBranch ||
        isReviewLinkPersistencePending(worktreeId, executionHostId)
      ) {
        return
      }
      // Why: restore the review head push target so push/status stay aligned after metadata loss.
      await get().updateWorktreeMeta(
        worktreeId,
        {
          pushTarget: initiatingBranch
            ? { ...resolvedPushTarget, localBranchName: initiatingBranch }
            : resolvedPushTarget
        },
        { executionHostId }
      )
    } finally {
      hostedReviewPushTargetLookupsInFlight.delete(lookup.key)
    }
  }
}
