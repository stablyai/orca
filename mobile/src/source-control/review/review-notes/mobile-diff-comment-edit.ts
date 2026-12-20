import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { createDeliveredDiffCommentMatcher } from '../../../../../src/shared/file-review/diff-comment-mutation'

export type UpdateMobileDiffCommentInput = {
  id: string
  body: string
  updatedAt: number
}

export function updateMobileDiffComment(
  comments: readonly DiffComment[],
  input: UpdateMobileDiffCommentInput
): { comments: DiffComment[]; comment: DiffComment | null } {
  const body = input.body.trim()
  if (!body) {
    return { comments: [...comments], comment: null }
  }
  let updatedComment: DiffComment | null = null
  const next = comments.map((comment) => {
    if (comment.id !== input.id) {
      return comment
    }
    updatedComment = {
      ...comment,
      body,
      updatedAt: input.updatedAt,
      sentAt: undefined
    }
    return updatedComment
  })
  return { comments: next, comment: updatedComment }
}

/** Marks only the revisions that were sent; a note changed since keeps its newer content sendable. */
export function markMobileDiffCommentsSent(
  comments: readonly DiffComment[],
  delivered: readonly DiffComment[],
  sentAt: number
): DiffComment[] {
  const isDelivered = createDeliveredDiffCommentMatcher(delivered)
  return comments.map((comment) => (isDelivered(comment) ? { ...comment, sentAt } : comment))
}

export function clearSentMobileDiffComments(comments: readonly DiffComment[]): DiffComment[] {
  return comments.filter((comment) => comment.sentAt === undefined)
}

export function getUnsentMobileDiffComments(comments: readonly DiffComment[]): DiffComment[] {
  return comments.filter((comment) => comment.sentAt === undefined)
}

export function countUnsentMobileDiffComments(comments: readonly DiffComment[]): number {
  return getUnsentMobileDiffComments(comments).length
}
