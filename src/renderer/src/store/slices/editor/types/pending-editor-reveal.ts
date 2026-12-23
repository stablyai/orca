export type PendingEditorReveal = {
  filePath: string
  fileId?: string
  line: number
  column: number
  matchLength: number
  /** Line and column come from ripgrep, which breaks lines at LF only. */
  lfPosition?: boolean
  viewStateId?: string
  canApply?: () => boolean
  onApplied?: () => void
}

export function matchesPendingEditorReveal(
  reveal: PendingEditorReveal | null,
  file: { id: string; filePath: string },
  viewStateId: string
): reveal is PendingEditorReveal {
  return (
    reveal !== null &&
    (!reveal.viewStateId || reveal.viewStateId === viewStateId) &&
    (reveal.fileId ? reveal.fileId === file.id : reveal.filePath === file.filePath)
  )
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
