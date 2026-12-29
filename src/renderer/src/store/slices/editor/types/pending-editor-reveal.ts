import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'
import type { SearchMatch } from '#shared/file-search/code-search-types'

export type DiskMatch = {
  match: SearchMatch
  /** Every match of the file, when known; tells identical lines apart. */
  fileMatches?: readonly SearchMatch[]
}

export type PositionRuntimeFile = (
  fileId: string,
  position: RuntimeFileOpenPosition | undefined,
  focus: boolean
) => void

export type PendingEditorReveal = {
  filePath: string
  fileId?: string
  line: number
  column: number
  matchLength: number
  immediateScroll?: boolean
  /** Line and column come from ripgrep, which breaks lines at LF only. */
  lfPosition?: boolean
  /** The line as read from disk, to find it again under unsaved edits. */
  diskMatch?: DiskMatch
  viewStateId?: string
  canApply?: () => boolean
  onApplied?: () => void
}

/** A heading a `file.md#heading` link asked the opened markdown view to reveal. */
export type PendingMarkdownAnchor = { fileId: string; anchor: string }

export type PendingEditorFocusRequest = {
  fileId: string
  worktreeId: string
  viewStateId: string
  /** What held focus when the open asked; weak so a stale request cannot keep a removed node alive. */
  focusedAtOpen: WeakRef<Element> | null
  expiresAt: number
  token: number
}

// Why: allow slow SSH mounts without leaving an unrelated future remount armed indefinitely.
export const EDITOR_FOCUS_REQUEST_TTL_MS = 30_000
