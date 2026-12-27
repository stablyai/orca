import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getReadonlyWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { canReadWorkspaceReferenceReview } from '@/lib/workspace/references/workspace-reference-review-source'
import {
  getWorkspaceReferenceRequest,
  getWorkspaceReferenceRuntimeVersion,
  matchWorkspaceReferenceReview,
  type WorkspaceReferenceRequest
} from '@/lib/workspace/references/workspace-reference-details'

function isUnloadedReview(review: WorktreeCardPrDisplay): boolean {
  return !review.url || !review.state
}

/** The one saved link that names this review; null when none or several do. */
export function findReviewReferenceRequest<T extends WorkspaceReferenceRequest>(
  requests: readonly T[],
  review: WorktreeCardPrDisplay | null
): T | null {
  if (!review) {
    return null
  }
  if (isUnloadedReview(review)) {
    // Only the number is known, so links to equal numbers in two repositories stay ambiguous.
    const sameNumber = requests.filter(
      ({ item }) =>
        item.type !== 'issue' && item.provider === review.provider && item.number === review.number
    )
    return sameNumber.length === 1 && canReadWorkspaceReferenceReview(sameNumber[0])
      ? sameNumber[0]
      : null
  }
  let match: T | null = null
  for (const request of requests) {
    if (
      matchWorkspaceReferenceReview(request.item, review) &&
      canReadWorkspaceReferenceReview(request, review.provider)
    ) {
      if (match) {
        return null
      }
      match = request
    }
  }
  return match
}

export function getCardReviewReferenceRequest(
  worktree: Worktree,
  repo: Repo | undefined,
  review: WorktreeCardPrDisplay | null
): WorkspaceReferenceRequest | null {
  const attachments = getReadonlyWorkspaceAttachments(worktree)
  if (attachments.length === 0 || !review) {
    return null
  }
  const runtimeVersion = getWorkspaceReferenceRuntimeVersion(worktree, repo)
  return findReviewReferenceRequest(
    attachments.map((item) => getWorkspaceReferenceRequest(item, worktree, repo, runtimeVersion)),
    review
  )
}

/** A PR is read once by branch and once by saved link; every card surface shows the same one. */
export function pickCurrentCardReview(
  review: WorktreeCardPrDisplay | null,
  fetchedAt: number | undefined,
  request: WorkspaceReferenceRequest | null,
  linkedEntry: AppState['hostedReviewCache'][string] | undefined
): WorktreeCardPrDisplay | null {
  const linked = linkedEntry?.data
  if (!review || !request || !linked || !matchWorkspaceReferenceReview(request.item, linked)) {
    return review
  }
  if (isUnloadedReview(review)) {
    return linked
  }
  // Why: a merge is final, so a later read that still says open came from an older cached answer.
  if ((review.state === 'merged') !== (linked.state === 'merged')) {
    return review.state === 'merged' ? review : linked
  }
  return linkedEntry.fetchedAt >= (fetchedAt ?? 0) ? linked : review
}
