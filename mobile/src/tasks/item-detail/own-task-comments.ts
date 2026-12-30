import type { DetailPayload } from '../mobile-tasks-provider-detail-types'

/** A read that began before this phone's comment was saved does not have it yet. */
export function withOwnComments(
  read: DetailPayload,
  kept: DetailPayload | undefined,
  readStartedAt: number
): DetailPayload {
  const own = kept?.comments.filter(
    (comment) =>
      (comment.savedAt ?? 0) >= readStartedAt && !read.comments.some(({ id }) => id === comment.id)
  )
  return own?.length ? { ...read, comments: [...read.comments, ...own] } : read
}
