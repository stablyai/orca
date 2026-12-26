import { AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES } from '../../../../src/shared/agent-session/agent-session-attachments'

// Keep contracts/errors free of Expo imports so a page-side instanceof cannot pull native picker code into the bundle.

export type MobileImageSource = 'library' | 'files'

export type PickedMobileImage = {
  // Raw base64 (no data: prefix); fed straight into the existing upload pipeline.
  readonly base64: string
  // Preview only; upload uses base64, and some sources cannot provide a local URI.
  readonly uri?: string
  // Non-image Files-app picks keep their name so the host saves the file under it.
  readonly fileName?: string
  // Decode hint for formats with no byte signature the phone recognizes (SVG, HEIC).
  readonly mime?: string
  // True when more unread items follow in the same multi-selection, so full drafts can stop without reading them.
  readonly hasMore?: boolean
}

export type PickedMobileFile = {
  readonly name: string
  readonly mime: string
  readonly byteLength: number
  // Read while uploading so a large file never sits in memory whole; valid until the picker iterates on.
  readonly readBytes: () => AsyncIterable<Uint8Array>
}

// Videos come from the photo library, which the Files app cannot reach on iOS; both stream like any file.
export type MobilePickedFileSource = 'files' | 'videos'

// Files stream to the host's chunked upload, so they share its ceiling rather than the in-memory image one.
export const MOBILE_PICKED_FILE_MAX_BYTES = AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES

/** A picked file left in the shell's cache and read a chunk at a time, so no whole copy sits in page memory. */
export type StagedMobileFile = {
  readonly name: string
  readonly byteLength: number
  /** Raw base64 of up to `length` bytes from `offset`; `eof` once the file ends. */
  readonly read: (offset: number, length: number) => Promise<{ base64: string; eof: boolean }>
  /** Keeps the shell's copy while the file waits its turn: the shell drops one left idle for five minutes. */
  readonly keepAlive: () => Promise<void>
  /** Frees the shell's copy; a page holds only a few at once. */
  readonly release: () => Promise<void>
}

/** The shell no longer holds a picked file (it was idle too long, e.g. while the app was in the background). */
export class MobilePickedFileGoneError extends Error {
  constructor() {
    super('The phone no longer has that file; pick it again')
    this.name = 'MobilePickedFileGoneError'
  }
}

/** `maxBytes` null: the shell refused it at its own limit, which an older shell doesn't report. */
export class MobileFileTooLargeError extends Error {
  readonly fileName: string | null

  constructor(
    fileName: string | null,
    readonly maxBytes: number | null = MOBILE_PICKED_FILE_MAX_BYTES
  ) {
    super(
      maxBytes === null
        ? `${fileName ?? 'That file'} is too large to pick`
        : `${fileName ?? 'That file'} is over ${Math.floor(maxBytes / (1024 * 1024))} MB`
    )
    this.name = 'MobileFileTooLargeError'
    this.fileName = fileName
  }
}

/** The shell already holds as many picked files as a page may; some must finish first. */
export class MobilePickedFilesBusyError extends Error {
  constructor() {
    super('Too many picked files are still waiting')
    this.name = 'MobilePickedFilesBusyError'
  }
}

export class ImageLibraryPermissionError extends Error {
  constructor() {
    super('Photo library permission denied')
    this.name = 'ImageLibraryPermissionError'
  }
}

// A hook supplies the page’s bridge context. Cancellation returns null/empty; refusal rejects so callers can show failure.
export type MediaPicker = {
  pickImage: (source: MobileImageSource) => Promise<PickedMobileImage | null>
  pickImages: (source: MobileImageSource) => AsyncIterable<PickedMobileImage>
  pickFiles: (from?: MobilePickedFileSource) => AsyncIterable<PickedMobileFile>
  /** Absent where the shell can't keep picked files for chunked reads (native screens, older shells). */
  pickStagedFiles?: () => Promise<readonly StagedMobileFile[]>
}
