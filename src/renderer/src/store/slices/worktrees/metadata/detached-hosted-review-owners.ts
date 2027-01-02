import type { Worktree } from '#shared/worktree/types'
import {
  branchHostedReviewOwner,
  savedHostedReviewOwner,
  type HostedReviewOwner
} from '#shared/worktree/hosted-review/hosted-review-branch-ownership'
import { canonicalHostedReviewBranchIdentity } from '#shared/worktree/hosted-review/hosted-review-links'
import {
  deleteCopyTombstones,
  moveCopyTombstones,
  reviewClearTombstoneKey
} from './worktree-copy-review-clear'

// Why its own map: what a copy proved before it detached must outlive the detached row, keyed
// like tombstones (id plus copy owner) so a same-path twin on another host keeps its own proof.
const detachedOwnersByCopy = new Map<
  string,
  { instanceId: string | undefined; owner: HostedReviewOwner }
>()

/** The copy's ownership before this observation; remembers it while `nextBranch` is detached. */
export function observeDetachedHostedReviewOwner(
  worktreeId: string,
  copyOwner: string,
  worktree: Worktree,
  nextBranch: string
): HostedReviewOwner | undefined {
  const key = reviewClearTombstoneKey(worktreeId, copyOwner)
  const remembered = detachedOwnersByCopy.get(key)
  const shown = branchHostedReviewOwner(worktree.branch, worktree)
  // A new head on the same branch is no switch, so the saved owner alone must not clear it.
  const switches = canonicalHostedReviewBranchIdentity(nextBranch) !== shown.branch
  const owner =
    worktree.branch !== ''
      ? (switches && savedHostedReviewOwner(worktree)) || shown
      : remembered?.instanceId === worktree.instanceId
        ? remembered?.owner
        : undefined
  if (nextBranch === '' && owner) {
    detachedOwnersByCopy.set(key, { instanceId: worktree.instanceId, owner })
  } else {
    detachedOwnersByCopy.delete(key)
  }
  return owner
}

export function hasDetachedHostedReviewOwners(): boolean {
  return detachedOwnersByCopy.size > 0
}

/** An attached listing row proves the copy reattached; its old proof must not judge a later detach. */
export function forgetDetachedOwner(worktreeId: string, copyOwner: string): void {
  detachedOwnersByCopy.delete(reviewClearTombstoneKey(worktreeId, copyOwner))
}

/** Every copy's proof for `worktreeId`, or all of them. */
export function deleteDetachedOwners(worktreeId?: string): void {
  if (worktreeId === undefined) {
    detachedOwnersByCopy.clear()
  } else {
    deleteCopyTombstones(detachedOwnersByCopy, worktreeId)
  }
}

export function moveDetachedOwners(oldWorktreeId: string, newWorktreeId: string): void {
  moveCopyTombstones(detachedOwnersByCopy, oldWorktreeId, newWorktreeId)
}
