// cancel stops a download the user walked away from, so no viewer opens over the next screen.
export type PdfOpener = {
  open: (file: { worktreeId: string; relativePath: string }) => Promise<void>
  cancel: () => void
}

// A refusal retrying cannot fix (no PDF app, outdated host), so the preview offers no Retry.
export class PdfOpenRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfOpenRefusedError'
  }
}

/** The workspace's host is too old to hand the phone a PDF; the preview offers the update instead. */
export class PdfHostOutdatedError extends PdfOpenRefusedError {
  constructor() {
    super('Update Orca where this workspace runs to open PDFs on mobile')
    this.name = 'PdfHostOutdatedError'
  }
}
