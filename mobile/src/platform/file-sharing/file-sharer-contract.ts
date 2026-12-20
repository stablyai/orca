export type FileShareTarget =
  | { worktreeId: string; relativePath: string }
  | { attachmentPath: string }

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: FileShareTarget) => Promise<void>
  cancel: () => void
  /** True only when the installed shell supports sharing chat attachment paths. */
  canShareAttachments?: boolean
}

// A refusal retrying cannot fix (too large, outdated host), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
