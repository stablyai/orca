import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import type { NewMobileDiffComment } from './mobile-diff-comments'
import type { MobileHighlightedDiffLine } from '../../../files/session-documents/mobile-file-syntax'
import type { FileDocState } from '../../../files/session-documents/session-document-state'

export type RenderableDiffLine = MobileHighlightedDiffLine<MobileDiffLine>

export type ReviewNoteAnnouncement = {
  readonly id: number
  readonly text: string
}

export type DiffCommentActions = {
  comments: DiffComment[]
  sendingCommentIds: ReadonlySet<string>
  busy: boolean
  /** Reads the diff again, when a note is started and before it is saved: most edits send no event. */
  readAgain: () => Promise<FileDocState | null>
  onAdd: (
    note: Pick<NewMobileDiffComment, 'id' | 'filePath' | 'pickedAt' | 'body'>,
    /** The note's line now; null once it is gone. */
    readLine: () => Promise<number | null>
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
