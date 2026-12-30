import type { QueryClient } from '@tanstack/react-query'
import { hostQueryKey, type HostQueryTarget } from '../../../query/host-query-key'
import type { BranchCompareOutcome } from '../../branches/mobile-branch-compare-outcome'
import { CHANGES_COMPARE_FAMILY } from '../../changes/use-changes-branch-compare'
import { gitStatusQuery, type GitStatusRead } from '../../changes/mobile-git-status-query'
import type { MobileGitBranchCompareReply } from '../../branches/git-compare-reply-schema'
import type {
  MobileDiffReviewCommit,
  ReviewReadyState
} from '../diff-state/mobile-diff-review-screen-model'

type ReviewNotes = Pick<ReviewReadyState, 'comments' | 'reviewState'>

const commitKey = (hostId: string, target: HostQueryTarget, commitOid: string) =>
  hostQueryKey(hostId, 'git.commitFiles', target, { commitOid })
const notesKey = (hostId: string, target: HostQueryTarget) =>
  hostQueryKey(hostId, 'review.notes', target, {})

/** A commit's files as last read, by its page or its review; both keep them for the other. */
export function readKeptCommit(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  commitOid: string
): MobileDiffReviewCommit | undefined {
  return queryClient.getQueryData(commitKey(hostId, target, commitOid))
}

export function keepCommit(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  commit: MobileDiffReviewCommit
): void {
  queryClient.setQueryData(commitKey(hostId, target, commit.commitOid), commit)
}

export function keepReviewNotes(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  { comments, reviewState }: ReviewNotes
): void {
  queryClient.setQueryData<ReviewNotes>(notesKey(hostId, target), { comments, reviewState })
}

/**
 * What the phone already knows of a review whose own reads are still out: the rows the tap came from and the
 * notes last read here. It draws the file and reads its diff; nothing is saved from it, as the notes can be old.
 */
export function readOpeningReview(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  commitOid: string | null
): ReviewReadyState | null {
  if (commitOid) {
    const commit = readKeptCommit(queryClient, hostId, target, commitOid)
    return commit ? commitReviewState(commit) : null
  }
  const read = queryClient.getQueryData<GitStatusRead>(
    hostQueryKey(hostId, gitStatusQuery.family, target, {})
  )
  if (read?.kind !== 'ready') {
    return null
  }
  const notes = queryClient.getQueryData<ReviewNotes>(notesKey(hostId, target))
  return {
    kind: 'ready',
    status: read.status,
    branchCompare: readShownCompare(queryClient, hostId, target, read.status.head),
    comments: notes?.comments ?? [],
    reviewState: notes?.reviewState ?? { version: 1, files: {} }
  }
}

/** One commit's files stand alone: no working tree, no notes and no viewed marks. */
export function commitReviewState(commit: MobileDiffReviewCommit): ReviewReadyState {
  return {
    kind: 'ready',
    status: { entries: [], conflictOperation: 'unknown' },
    branchCompare: null,
    commit,
    comments: [],
    reviewState: { version: 1, files: {} }
  }
}

// The newest compare Changes read for this HEAD: the rows a tap on a committed file came from.
function readShownCompare(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  head: string | undefined
): MobileGitBranchCompareReply | null {
  let shown: { result: MobileGitBranchCompareReply; at: number } | null = null
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ['orca', hostId, CHANGES_COMPARE_FAMILY, target]
  })) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the family's own query writes it.
    const outcome = query.state.data as BranchCompareOutcome | undefined
    const at = query.state.dataUpdatedAt
    if (
      outcome?.kind === 'ready' &&
      outcome.result.summary.headOid === head &&
      (shown === null || at > shown.at)
    ) {
      shown = { result: outcome.result, at }
    }
  }
  return shown?.result ?? null
}
