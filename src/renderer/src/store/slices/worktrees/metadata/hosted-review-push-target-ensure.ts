import type { WorktreeSlice } from '../worktree-slice-contract'
import {
  getHostedReviewPushTargetLookup,
  hostedReviewPushTargetLookupsInFlight
} from './hosted-review-push-target'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { canonicalHostedReviewBranchIdentity } from '../../../../../../shared/worktree/hosted-review/hosted-review-links'
import { getPublishTargetDisplayName } from '../../../../../../shared/git/remotes/git-publish-target-status'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createEnsureHostedReviewPushTarget(
  _set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['ensureHostedReviewPushTarget'] {
  return async (worktreeId, renamedBranchPR) => {
    const worktree = get().getKnownWorktreeById(worktreeId)
    if (!worktree || worktree.pushTarget) {
      return
    }
    const lookup = getHostedReviewPushTargetLookup(worktree, renamedBranchPR)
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
      if (
        renamedBranchPR != null &&
        get().remoteStatusesByWorktree[worktreeId]?.upstreamName !==
          getPublishTargetDisplayName(resolvedPushTarget)
      ) {
        return
      }
      const current = get().getKnownWorktreeById(worktreeId)
      if (!current || current.pushTarget) {
        return
      }
      const currentLookup = getHostedReviewPushTargetLookup(current, renamedBranchPR)
      if (currentLookup?.key !== lookup.key) {
        return
      }
      if (canonicalHostedReviewBranchIdentity(current.branch) !== initiatingBranch) {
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
