import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import {
  getHostedReviewPushTargetLookup,
  hostedReviewPushTargetLookupsInFlight
} from './hosted-review-push-target'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { canonicalHostedReviewBranchIdentity } from '../../../../../../shared/worktree/hosted-review/hosted-review-links'

export function createEnsureHostedReviewPushTarget(
  _set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['ensureHostedReviewPushTarget'] {
  return async (worktreeId) => {
    const worktree = get().getKnownWorktreeById(worktreeId)
    if (!worktree || worktree.pushTarget) {
      return
    }
    const lookup = getHostedReviewPushTargetLookup(worktree)
    if (!lookup || hostedReviewPushTargetLookupsInFlight.has(lookup.key)) {
      return
    }
    const initiatingBranch = canonicalHostedReviewBranchIdentity(worktree.branch)
    hostedReviewPushTargetLookupsInFlight.add(lookup.key)
    try {
      // Why: an ambiguous owner is a skip, not a crash — this runs as fire-and-forget background restoration.
      const ownerTarget = runtimeTargetForWorkspaceOwner(get(), { workspaceId: worktreeId })
      if (!ownerTarget) {
        return
      }
      const resolvedPushTarget = await lookup.resolve(ownerTarget)
      if (!resolvedPushTarget) {
        return
      }
      const current = get().getKnownWorktreeById(worktreeId)
      if (!current || current.pushTarget) {
        return
      }
      const currentLookup = getHostedReviewPushTargetLookup(current)
      if (currentLookup?.key !== lookup.key) {
        return
      }
      const currentBranch = canonicalHostedReviewBranchIdentity(current.branch)
      if (initiatingBranch && currentBranch !== initiatingBranch) {
        return
      }
      // Why: restore the review head push target so push/status stay aligned after metadata loss.
      await get().updateWorktreeMeta(worktreeId, {
        pushTarget: initiatingBranch
          ? { ...resolvedPushTarget, localBranchName: initiatingBranch }
          : resolvedPushTarget
      })
    } finally {
      hostedReviewPushTargetLookupsInFlight.delete(lookup.key)
    }
  }
}
