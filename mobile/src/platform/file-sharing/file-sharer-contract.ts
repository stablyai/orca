/** A workspace file, or a host file outside every workspace read through the host's grant. */
export type SharedHostFile =
  | { worktreeId: string; relativePath: string }
  | { worktreeId: string; absolutePath: string; grantId: string }

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: SharedHostFile) => Promise<void>
  /** Granted files need native.artifact.share; older shells share workspace files only. */
  canShareGrantedFiles: boolean
  cancel: () => void
}

// A refusal retrying cannot fix (too large, outdated host), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
