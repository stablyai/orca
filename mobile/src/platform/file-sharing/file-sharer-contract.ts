/** A workspace file, a file outside the workspace read under a host grant, or a chat attachment. */
export type ShareableFile =
  | { worktreeId: string; relativePath: string }
  | { worktreeId: string; absolutePath: string; grantId: string }
  | { attachmentPath: string }

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: ShareableFile) => Promise<void>
  /** Keeps the file on the phone; false where the phone could only offer its share sheet. */
  save: (file: ShareableFile) => Promise<boolean>
  cancel: () => void
}

// A refusal retrying cannot fix (too large, outdated host), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
