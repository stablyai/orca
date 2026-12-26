import type { PRComment } from '../../../shared/github/comments/comment-types'

export function hiddenCommentFields(comment: {
  isMinimized?: boolean | null
  minimizedReason?: string | null
}): Pick<PRComment, 'isResolved' | 'hiddenReason'> {
  // isResolved also folds it on paired apps that predate hiddenReason.
  return comment.isMinimized === true
    ? { isResolved: true, hiddenReason: comment.minimizedReason || 'unknown' }
    : {}
}
