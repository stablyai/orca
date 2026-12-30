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

/** A note edited since it was sent stays unsent: the agent never got its new text. */
export function markMobileDiffCommentsSent(
  comments: readonly DiffComment[],
  delivered: readonly DiffComment[],
  sentAt: number
): DiffComment[] {
  const wasDelivered = createDeliveredDiffCommentMatcher(delivered)
  return comments.map((comment) => (wasDelivered(comment) ? { ...comment, sentAt } : comment))
}

export function clearSentMobileDiffComments(comments: readonly DiffComment[]): DiffComment[] {
  return comments.filter((comment) => comment.sentAt === undefined)
}

export function getUnsentMobileDiffComments(comments: readonly DiffComment[]): DiffComment[] {
  return comments.filter((comment) => comment.sentAt === undefined)
}
