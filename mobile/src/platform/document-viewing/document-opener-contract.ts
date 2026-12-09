import type { MobileTerminalArtifactPreviewSource } from '../../files/terminal-artifacts/mobile-terminal-artifact-grant-refresh'

/** PDFs go through native.pdf.view; Office files through native.document.view, which only newer shells grant. */
export type DocumentKind = 'pdf' | 'office'

export type DocumentOpenFile =
  | { worktreeId: string; relativePath: string }
  | { attachmentPath: string }
  | { terminalArtifact: MobileTerminalArtifactPreviewSource }

// cancel stops a download the user walked away from, so no viewer opens over the next screen.
export type DocumentOpener = {
  /** A workspace file, a chat attachment in the host's attachment store, or a granted file outside the workspace. */
  open: (file: DocumentOpenFile) => Promise<void>
  cancel: () => void
}

// A refusal retrying cannot fix (no viewer app, outdated host), so the preview offers no Retry.
export class DocumentOpenRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DocumentOpenRefusedError'
  }
}

/** The workspace's host is too old to hand the phone a file; the preview offers the update instead. */
export class DocumentHostOutdatedError extends DocumentOpenRefusedError {
  constructor() {
    super('Update Orca where this workspace runs to open this file on mobile')
    this.name = 'DocumentHostOutdatedError'
  }
}
