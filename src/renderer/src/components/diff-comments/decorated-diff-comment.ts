import type { DiffComment } from '#shared/file-review/diff-comment-types'

export type DecoratedDiffComment = DiffComment & {
  author?: string
  authorAvatarUrl?: string
  /** ISO date; the card shows how long ago it was. */
  postedAt?: string
  url?: string
  bodyImageUrls?: Record<string, string>
  canDelete?: boolean
  canEdit?: boolean
  isResolved?: boolean
}
