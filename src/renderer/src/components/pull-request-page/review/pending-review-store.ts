import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { GitHubPRReviewDraftComment } from '../../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

/** The commented code as it read when the comment was written; display only, never sent. */
export type PendingReviewSnippet = { startLine: number; lines: string[] }

export type PendingReviewComment = GitHubPRReviewDraftComment & {
  id: string
  createdAt: number
  snippet?: PendingReviewSnippet
}

export type PendingReview = {
  comments: PendingReviewComment[]
  summary: string
  /** PR head the line comments were written on; like GitHub, the review is submitted against it. */
  commitId?: string
}

const EMPTY_REVIEW: PendingReview = { comments: [], summary: '' }

// Why: a review stays local until submitted, so it lives for the app session and survives tab switches.
const pendingReviewStore = createStore<{ reviews: Record<string, PendingReview> }>(() => ({
  reviews: {}
}))

let nextPendingCommentId = 0

export function pendingReviewKey(args: {
  repoId?: string | null
  repoPath?: string | null
  sourceContext?: TaskSourceContext | null
  prRepo?: GitHubOwnerRepo | null
  prNumber: number
}): string {
  return [
    args.repoId || args.repoPath || '',
    args.prRepo ? githubRepoIdentityKey(args.prRepo) : '',
    args.sourceContext?.hostId ?? LOCAL_EXECUTION_HOST_ID,
    args.prNumber
  ].join('\0')
}

function updateReview(key: string, update: (review: PendingReview) => PendingReview): void {
  pendingReviewStore.setState(({ reviews }) => {
    const updated = update(reviews[key] ?? EMPTY_REVIEW)
    // Why: the commit only anchors line comments, so the next first comment captures the head afresh.
    const next =
      updated.comments.length === 0 ? { comments: [], summary: updated.summary } : updated
    const { [key]: _previous, ...rest } = reviews
    return {
      reviews: next.comments.length === 0 && !next.summary ? rest : { ...rest, [key]: next }
    }
  })
}

export function addPendingReviewComment(
  key: string,
  comment: GitHubPRReviewDraftComment & { snippet?: PendingReviewSnippet },
  headSha: string | undefined
): void {
  nextPendingCommentId += 1
  const entry: PendingReviewComment = {
    ...comment,
    id: `pending-${Date.now()}-${nextPendingCommentId}`,
    createdAt: Date.now()
  }
  updateReview(key, (review) => ({
    ...review,
    commitId: review.comments.length > 0 ? review.commitId : headSha,
    comments: [...review.comments, entry]
  }))
}

export function updatePendingReviewComment(key: string, id: string, body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed) {
    return false
  }
  updateReview(key, (review) => ({
    ...review,
    comments: review.comments.map((comment) =>
      comment.id === id ? { ...comment, body: trimmed } : comment
    )
  }))
  return true
}

export function removePendingReviewComment(key: string, id: string): void {
  updateReview(key, (review) => ({
    ...review,
    comments: review.comments.filter((comment) => comment.id !== id)
  }))
}

export function setPendingReviewSummary(key: string, summary: string): void {
  updateReview(key, (review) => ({ ...review, summary }))
}

export function clearPendingReview(key: string): void {
  updateReview(key, () => EMPTY_REVIEW)
}

/** Drops what a submitted review carried; comments added or edited while it was in flight stay pending. */
export function completePendingReview(key: string, submitted: PendingReview): void {
  const submittedBodies = new Map(submitted.comments.map((comment) => [comment.id, comment.body]))
  updateReview(key, (review) => ({
    ...review,
    summary: review.summary === submitted.summary ? '' : review.summary,
    comments: review.comments.filter((comment) => submittedBodies.get(comment.id) !== comment.body)
  }))
}

/** Puts a discarded review back, keeping comments added since. */
export function restorePendingReview(key: string, discarded: PendingReview): void {
  updateReview(key, (review) => ({
    summary: review.summary || discarded.summary,
    commitId: discarded.comments.length > 0 ? discarded.commitId : review.commitId,
    comments: [
      ...discarded.comments,
      ...review.comments.filter((comment) => !discarded.comments.some((d) => d.id === comment.id))
    ]
  }))
}

export function getPendingReview(key: string): PendingReview {
  return pendingReviewStore.getState().reviews[key] ?? EMPTY_REVIEW
}

export function usePendingReview(key: string): PendingReview {
  return useStore(pendingReviewStore, (state) => state.reviews[key] ?? EMPTY_REVIEW)
}
