import { nextChunkedUploadLength } from './chunked-upload-registry'

const MAX_QUEUED_APPEND_CHUNKS = 8

/** An upload being received: where its bytes go, how many came, and what teardown may undo. */
export type InFlightUpload = {
  callerKey: string
  uploadDir: string
  name: string
  /** Null for an item's staged upload, which no chat holds yet. */
  sessionId: string | null
  expectedLength: number
  receivedLength: number
  /** Offset after all admitted (queued + written) chunks; advances before disk I/O finishes. */
  queuedLength: number
  queuedChunks: number
  appendChain: Promise<void>
  stopWatching?: () => void
  /** Set once this upload created its folder or part file, so teardown undoes only those. */
  owned: boolean
  part: boolean
}

export function createInFlightUpload(args: {
  callerKey: string
  uploadDir: string
  name: string
  sessionId?: string
  byteLength: number
}): InFlightUpload {
  return {
    callerKey: args.callerKey,
    uploadDir: args.uploadDir,
    name: args.name,
    sessionId: args.sessionId ?? null,
    expectedLength: args.byteLength,
    receivedLength: 0,
    queuedLength: 0,
    queuedChunks: 0,
    appendChain: Promise.resolve(),
    owned: false,
    part: false
  }
}

export function prepareUploadChunk(
  upload: InFlightUpload,
  offset: number,
  content: Uint8Array | string
) {
  if (upload.queuedChunks >= MAX_QUEUED_APPEND_CHUNKS) {
    throw new Error('Too many attachment chunks are queued')
  }
  const bytes = typeof content === 'string' ? Buffer.from(content, 'base64') : content
  const nextQueuedLength = nextChunkedUploadLength(
    { expectedLength: upload.expectedLength, receivedLength: upload.queuedLength },
    offset,
    bytes.byteLength,
    {
      outOfOrder: 'Attachment chunk offset is out of order',
      exceeded: 'Attachment upload exceeded its declared size'
    }
  )
  return { bytes, nextQueuedLength }
}

export type WatchUploadConnection = (abort: () => Promise<void>) => () => void

export function watchUploadConnection(
  upload: InFlightUpload,
  onDisconnect: WatchUploadConnection,
  abort: () => Promise<unknown>
): void {
  if (upload.queuedLength !== 0 || upload.queuedChunks !== 0 || upload.stopWatching) {
    throw new Error('Attachment upload has already started')
  }
  // Releasing a registration also runs its cleanup. Abort only for a live upload.
  const release = onDisconnect(async () => {
    if (upload.stopWatching) {
      upload.stopWatching = undefined
      await abort()
    }
  })
  upload.stopWatching = () => {
    upload.stopWatching = undefined
    release()
  }
}
