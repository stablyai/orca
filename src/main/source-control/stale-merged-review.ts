import type { HostedReviewLocalGitOptions } from './hosted-review-git-options'
import { readCurrentReviewHead } from './review-current-head'
import {
  COMMIT_ID_SET_RETENTION,
  MergedReviewMembershipMemo
} from './merged-review-membership-memo'
import { mergedReviewHeadIsEquivalent } from './merged-review-head-equivalence'

export type MergedReviewCommits = {
  ids: ReadonlySet<string>
  head?: string | null
}

export type StaleMergedReviewMemos = {
  commits: MergedReviewMembershipMemo<MergedReviewCommits>
  rebaseProof: MergedReviewMembershipMemo<boolean>
}

export function createStaleMergedReviewMemos(): StaleMergedReviewMemos {
  return {
    commits: new MergedReviewMembershipMemo<MergedReviewCommits>({
      ...COMMIT_ID_SET_RETENTION,
      weight: ({ ids }) => COMMIT_ID_SET_RETENTION.weight(ids),
      ttl: ({ ids }) => COMMIT_ID_SET_RETENTION.ttl(ids)
    }),
    // The rebase proof spawns several git processes; polling must not repeat it for an unchanged key.
    rebaseProof: new MergedReviewMembershipMemo<boolean>({
      weight: () => 1,
      maxWeight: 200,
      // A fetch can make an unproven rebase provable without changing this key.
      ttl: (proven) => (proven ? 6 * 60 * 60_000 : 5 * 60_000)
    })
  }
}

/** An unlinked merged review from an earlier use of a reused branch name is history, not this branch's review. */
export async function isStaleMergedReview(args: {
  memos: StaleMergedReviewMemos
  // Only use a head frozen at merge time. Other providers derive it from the commit list.
  reviewHead: string | null
  baseBranchName: string | undefined
  // Identifies the review's commit list across polls.
  commitsKey: string
  readCommits: () => Promise<MergedReviewCommits>
  repoPath: string
  connectionId?: string | null
  localGitOptions: HostedReviewLocalGitOptions
  currentHeadOid?: string | null
  userRefresh?: boolean
}): Promise<boolean> {
  const currentHead =
    args.currentHeadOid?.trim() ||
    (await readCurrentReviewHead(args.repoPath, args.connectionId, args.localGitOptions))
  // An unreadable HEAD proves nothing; keep the merged review rather than report no review.
  if (!currentHead) {
    return false
  }
  if (args.reviewHead === currentHead) {
    return false
  }
  // A checkout behind the merged review (web-applied suggestion, push from another clone) is still this review.
  const commits = await args.memos.commits
    .read(args.commitsKey, args.readCommits, { refreshFailed: args.userRefresh })
    // A transient commits failure keeps the review, so it cannot refuse Create PR for the failure TTL.
    .catch(() => null)
  if (!commits || commits.ids.has(currentHead.toLowerCase())) {
    return false
  }
  const reviewHead = args.reviewHead ?? commits.head
  if (!reviewHead) {
    return true
  }
  // A local rebase mints a SHA the forge never saw; prove it adds nothing beyond the merged review.
  const isEquivalentRebase = await args.memos.rebaseProof.read(
    JSON.stringify([
      args.connectionId ?? null,
      args.localGitOptions.wslDistro ?? null,
      args.repoPath,
      reviewHead,
      currentHead,
      args.baseBranchName ?? null
    ]),
    () =>
      mergedReviewHeadIsEquivalent({
        repoPath: args.repoPath,
        connectionId: args.connectionId,
        localGitOptions: args.localGitOptions,
        reviewHeadOid: reviewHead,
        baseBranchName: args.baseBranchName,
        headOid: currentHead
      }),
    { bypass: args.userRefresh }
  )
  return !isEquivalentRebase
}
