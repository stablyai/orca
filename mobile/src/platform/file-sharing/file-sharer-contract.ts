type SharedFile = { worktreeId: string; relativePath: string }
/** A host file outside every workspace, readable through the grant the host issued for it. */
export type GrantedSharedFile = { worktreeId: string; absolutePath: string; grantId: string }

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: SharedFile) => Promise<void>
  cancel: () => void
  /** Share for a granted file, stopped by the same cancel; null where the app cannot. */
  shareGranted: ((file: GrantedSharedFile) => Promise<void>) | null
  /** Copies a video into the gallery; null where the phone or its app cannot. */
  saveVideo: ((file: SharedFile) => Promise<void>) | null
  cancelVideoSave: () => void
}

// A refusal retrying cannot fix (too large, outdated host), with copy the page can show as is.
export class FileShareRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileShareRefusedError'
  }
}
