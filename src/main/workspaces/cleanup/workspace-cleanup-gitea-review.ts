import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getProvenWorkspaceReferenceIdentity } from '../../../shared/workspace-attachments/workspace-reference-identity'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import type { WorkspaceAttachment, Worktree } from '../../../shared/worktree/types'

export type WorkspaceCleanupGiteaReview = {
  repoId: string
  repoPath: string
  number: number
  review: HostedReviewInfo
  verifiedAt: number
}

export type WorkspaceCleanupGiteaReviews = ReadonlyMap<string, WorkspaceCleanupGiteaReview>

type ReviewRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>

/** A pass's provider answer cannot settle a relinked workspace or another host's checkout. */
export function readWorkspaceCleanupGiteaReview(
  worktree: Pick<Worktree, 'id' | 'hostId' | 'linkedGiteaPR'>,
  repo: ReviewRepo,
  reviews: WorkspaceCleanupGiteaReviews | undefined,
  now = Date.now()
): HostedReviewInfo | undefined {
  const entry = reviews?.get(worktreeIdentityKey(worktree.id))
  if (
    !entry ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    normalizeExecutionHostId(getWorktreeExecutionHostId(worktree, repo)) !==
      LOCAL_EXECUTION_HOST_ID ||
    entry.repoId !== repo.id ||
    entry.repoPath !== repo.path ||
    entry.number !== worktree.linkedGiteaPR ||
    entry.review.provider !== 'gitea' ||
    entry.review.number !== entry.number ||
    now - entry.verifiedAt >= 5 * 60 * 1000
  ) {
    return undefined
  }
  return entry.review
}

/** Keep secondary/cross-provider attachments unless every supplied identity matches. */
export function isSettledGiteaCleanupAttachment(
  attachment: WorkspaceAttachment,
  repo: ReviewRepo,
  review: HostedReviewInfo | undefined
): boolean {
  if (
    attachment.provider !== 'gitea' ||
    attachment.type !== 'pr' ||
    !review ||
    (review.state !== 'merged' && review.state !== 'closed') ||
    attachment.number !== review.number ||
    (attachment.repoId !== undefined && attachment.repoId !== repo.id) ||
    // Task-source identities currently describe other providers, never a Gitea repository.
    attachment.taskSourceContext !== undefined
  ) {
    return false
  }
  const identity = getProvenWorkspaceReferenceIdentity({
    provider: 'gitea',
    type: 'pr',
    number: review.number,
    url: review.url
  })
  return (
    identity !== undefined &&
    (attachment.url === undefined || getProvenWorkspaceReferenceIdentity(attachment) === identity)
  )
}
