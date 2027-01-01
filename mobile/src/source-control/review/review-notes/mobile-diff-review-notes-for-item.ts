import type { DiffComment } from '#shared/file-review/diff-comment-types'
import {
  mobileDiffReviewCommentMatchesItem,
  type MobileDiffReviewQueueItem
} from '../diff-state/mobile-diff-review-queue'

// Only the review screen reads this; kept out of the review modules the session route shares so their chunk stays merged.

type UnstagedContent = (() => string) | 'too-large'

/** A saved content id cannot be verified against a diff the host has omitted. */
function isMobileDiffReviewCommentStale(
  comment: DiffComment,
  diffIdentity: string,
  content: UnstagedContent | undefined
): boolean {
  // The same text is the same diff, though the file's counts were read later than the note's lines.
  if (comment.unstagedDiffContentId !== undefined && content !== undefined) {
    return content === 'too-large' || comment.unstagedDiffContentId !== content()
  }
  return comment.diffIdentity !== undefined && comment.diffIdentity !== diffIdentity
}

/** The open file's notes by line, and which were written against an older version of its diff. */
export function mobileDiffReviewNotesForItem(
  comments: readonly DiffComment[],
  item: MobileDiffReviewQueueItem | null,
  content?: UnstagedContent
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
    if (isMobileDiffReviewCommentStale(comment, item.diffIdentity, content)) {
      staleCommentIds.add(comment.id)
    }
  }
  return { commentsByLine, staleCommentIds }
}
