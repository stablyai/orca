import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import type { NewMobileDiffComment } from './mobile-diff-comments'
import type { MobileHighlightedDiffLine } from '../../../files/session-documents/mobile-file-syntax'

export type RenderableDiffLine = MobileHighlightedDiffLine<MobileDiffLine>

export type ReviewNoteAnnouncement = {
  readonly id: number
  readonly text: string
}

export type DiffCommentActions = {
  comments: DiffComment[]
  sendingCommentIds: ReadonlySet<string>
  busy: boolean
  /** A note is being started, so the diff is read again: most edits send no event. */
  onStart: () => void
  onAdd: (
    note: Pick<NewMobileDiffComment, 'id' | 'filePath' | 'lineNumber' | 'pickedAt' | 'body'>
  ) => Promise<boolean>
  onDelete: (commentId: string) => Promise<void>
  onCopyAll: () => Promise<boolean>
  onSendAll: () => void
}

export type DiffNotesDelivery = {
  prompt: string
  comments: DiffComment[]
}

export type DiffSyntaxState = {
  language: string
  lines: RenderableDiffLine[]
}
