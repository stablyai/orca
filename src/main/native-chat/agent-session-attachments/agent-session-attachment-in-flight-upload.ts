export type UploadRequest = {
  callerKey: string
  sessionId?: string
  pasteId?: string
  name: string
  byteLength: number
}

/** An upload being received: where its bytes go, how many came, and what teardown may undo. */
export type InFlightUpload = {
  callerKey: string
  uploadDir: string
  name: string
  /** Null for an item's staged upload, which no chat holds yet. */
  sessionId: string | null
  pasteId?: string
  expectedLength: number
  receivedLength: number
  /** Offset after all admitted (queued + written) chunks; advances before disk I/O finishes. */
  queuedLength: number
  queuedChunks: number
  appendChain: Promise<void>
  /** Set once this upload created its folder or part file, so teardown undoes only those. */
  owned: boolean
  part: boolean
}

export function createInFlightUpload(args: UploadRequest & { uploadDir: string }): InFlightUpload {
  return {
    callerKey: args.callerKey,
    uploadDir: args.uploadDir,
    name: args.name,
    sessionId: args.sessionId ?? null,
    pasteId: args.pasteId,
    expectedLength: args.byteLength,
    receivedLength: 0,
    queuedLength: 0,
    queuedChunks: 0,
    appendChain: Promise.resolve(),
    owned: false,
    part: false
  }
}
