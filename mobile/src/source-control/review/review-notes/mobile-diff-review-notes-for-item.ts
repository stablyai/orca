import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import {
  mobileDiffReviewCommentMatchesItem,
  type MobileDiffReviewQueueItem
} from '../diff-state/mobile-diff-review-queue'

// Only the review screen reads this; kept out of the review modules the session route shares so their chunk stays merged.

/** A note is stale when the file's status identity or its loaded unstaged content changed since it was written. */
function isMobileDiffReviewCommentStale(
  comment: DiffComment,
  diffIdentity: string,
  readUnstagedDiffContentId: (() => string) | undefined
): boolean {
  if (comment.diffIdentity !== undefined && comment.diffIdentity !== diffIdentity) {
    return true
  }
  return (
    comment.unstagedDiffContentId !== undefined &&
    readUnstagedDiffContentId !== undefined &&
    comment.unstagedDiffContentId !== readUnstagedDiffContentId()
  )
}

/** The open file's notes by line, and which were written against an older version of its diff. */
export function mobileDiffReviewNotesForItem(
  comments: readonly DiffComment[],
  item: MobileDiffReviewQueueItem | null,
  readUnstagedDiffContentId?: () => string
): { commentsByLine: Map<number, DiffComment[]>; staleCommentIds: Set<string> } {
  const commentsByLine = new Map<number, DiffComment[]>()
  const staleCommentIds = new Set<string>()
  if (!item) {
    return { commentsByLine, staleCommentIds }
  }
  for (const comment of comments) {
    if (!mobileDiffReviewCommentMatchesItem(comment, item)) {
      continue
    }
    commentsByLine.set(comment.lineNumber, [
      ...(commentsByLine.get(comment.lineNumber) ?? []),
      comment
    ])
    if (isMobileDiffReviewCommentStale(comment, item.diffIdentity, readUnstagedDiffContentId)) {
      staleCommentIds.add(comment.id)
    }
  }
  return { commentsByLine, staleCommentIds }
}
