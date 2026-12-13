import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { WorkspaceAttachmentMetadata } from '../../../shared/workspace-attachments/workspace-attachment-legacy'
import { getReadonlyWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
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
  worktree: Pick<Worktree, 'id' | 'hostId'> & WorkspaceAttachmentMetadata,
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
  const attachments = getReadonlyWorkspaceAttachments(worktree).filter(
    (attachment) =>
      attachment.provider === 'gitea' &&
      attachment.type === 'pr' &&
      attachment.number === entry.number
  )
  if (
    attachments.length === 0 ||
    attachments.some((attachment) => !matchesGiteaCleanupReview(attachment, repo, entry.review))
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
  return (
    review !== undefined &&
    (review.state === 'merged' || review.state === 'closed') &&
    matchesGiteaCleanupReview(attachment, repo, review)
  )
}

function matchesGiteaCleanupReview(
  attachment: WorkspaceAttachment,
  repo: ReviewRepo,
  review: HostedReviewInfo
): boolean {
  if (
    attachment.provider !== 'gitea' ||
    attachment.type !== 'pr' ||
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
