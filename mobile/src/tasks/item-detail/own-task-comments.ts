import type { DetailComment, DetailPayload } from '../mobile-tasks-provider-detail-types'

/** A read that began before this phone's comment was saved does not have it yet. */
export function withOwnComments(
  read: DetailPayload,
  kept: DetailPayload | undefined,
  readStartedAt: number
): DetailPayload {
  const own = kept?.comments.filter(
    (comment) =>
      (comment.sending || (comment.savedAt ?? 0) >= readStartedAt) &&
      !read.comments.some(({ id }) => id === comment.id)
  )
  return own?.length ? { ...read, comments: [...read.comments, ...own] } : read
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
