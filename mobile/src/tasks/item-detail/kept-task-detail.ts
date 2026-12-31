import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailComment, DetailPayload } from '../mobile-tasks-provider-detail-types'
import { isReviewItem } from './mobile-tasks-item-mapping'

/** Whether some of its comments could not be read. An issue's can fail with its description. */
export function hasUnreadComments(item: ActionableTaskItem, detail: DetailPayload): boolean {
  if (detail.provider === 'gitlab' || detail.provider === 'gitea') {
    return false
  }
  return (
    detail.commentsLoaded === false ||
    (detail.provider === 'github' &&
      !isReviewItem(item) &&
      detail.bodyUnavailable === true &&
      !detail.commentsLoaded &&
      detail.comments.length === 0)
  )
}

/** The details just read, with what is shown of any part that could not be read or came after it began. */
export function withKeptDetail(
  item: ActionableTaskItem,
  read: DetailPayload,
  kept: DetailPayload | undefined,
  readStartedAt: number
): DetailPayload {
  if (!kept) {
    return read
  }
  const isUnread = hasUnreadComments(item, read)
  const missing = kept.comments.filter(
    (comment) =>
      (isUnread || comment.sending || (comment.savedAt ?? 0) >= readStartedAt) &&
      !read.comments.some(({ id }) => id === comment.id)
  )
  const comments = [...read.comments, ...missing]
  if (isUnread && read.comments.length > 0) {
    comments.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
  }
  if (read.provider === 'github' && read.bodyUnavailable && kept.provider === 'github') {
    const { body, bodyUnavailable, imageUrls } = kept
    // Kept comments still say they could not be read again, with Retry.
    const commentsLoaded = isUnread ? false : read.commentsLoaded
    return { ...read, comments, commentsLoaded, body, bodyUnavailable, imageUrls }
  }
  return { ...read, comments }
}

/** The comment on its way under `localId`, as the computer saved it, or gone when it did not. */
export function settleOwnComment(
  kept: DetailPayload | undefined,
  localId: string,
  saved?: DetailComment
): DetailPayload | undefined {
  if (!kept) {
    return undefined
  }
  const others = kept.comments.filter(({ id }) => id !== localId)
  const isListed = others.some(({ id }) => id === saved?.id)
  return { ...kept, comments: saved && !isListed ? [...others, saved] : others }
}
