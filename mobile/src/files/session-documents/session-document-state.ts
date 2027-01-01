import type { MobileFileMedia } from '../media/mobile-file-media'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'

export type MarkdownDocState =
  | { status: 'loading' }
  | {
      status: 'ready'
      content: string
      localContent: string
      baseVersion: string
      isDirty: boolean
      editable: boolean
      stale?: boolean
      saving?: boolean
      saveError?: string
      /** What saves sent when the connection took their answer: the file may hold one of them already. */
      lostSaves?: readonly string[]
      /** The editor's text that `content` saved in the file's own spelling; both open alike. */
      savedFrom?: string
      /** The computer's file changed under these edits, so only Overwrite can save them. */
      conflict?: true
      /** Changes only on phone edits and saves, not host metadata updates. */
      localRevision?: number
      readOnlyReason?: string
      truncated?: true
      byteLength?: number
    }
  | { status: 'error'; message: string }

export type FileDocState =
  | { status: 'ready'; kind: 'media'; media: MobileFileMedia; refreshSeq?: number }
  | { status: 'loading' }
  | { status: 'ready'; kind: 'file'; content: string; truncated: boolean; byteLength: number }
  | { status: 'ready'; kind: 'diff'; lines: MobileDiffLine[]; truncated: boolean }
  | { status: 'ready'; kind: 'image'; dataUri: string; sharePath?: string }
  | { status: 'ready'; kind: 'html'; content: string }
  | { status: 'ready'; kind: 'svg'; content: string; truncated: boolean; byteLength: number }
  | { status: 'error'; message: string; sharePath?: string }

export type ReadyFileDocState = Extract<FileDocState, { status: 'ready' }>

export type DirtyMarkdownDraft = {
  tabId: string
  title: string
  content: string
  /** Its save is on the way already. */
  saving?: boolean
  /** Words kept from before a relaunch, in no open document yet: the version they were typed on. */
  keptOnVersion?: string
}

/** Notes with unsaved words that something would throw away; `proceed` does it once they are saved or given up. */
export type UnsavedNotes = {
  drafts: readonly DirtyMarkdownDraft[]
  proceed: () => void
}
