import type { BridgeFileSaveTarget } from '../../mobile-web-shell/bridge/native-capabilities/bridge-file-save'

type SharedFile = { worktreeId: string; relativePath: string }

// cancel stops a download the user walked away from, so no share sheet opens over the next screen.
export type FileSharer = {
  share: (file: SharedFile) => Promise<void>
  cancel: () => void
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

export type DeviceFileSaver = {
  size: (file: BridgeFileSaveTarget) => Promise<number | undefined>
  save: (file: BridgeFileSaveTarget) => Promise<boolean>
  cancel: () => void
}
