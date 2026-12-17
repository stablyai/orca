// Stored attachments larger than one agentSessionAttachment.read reply, read in ranges through the
// host's agentSessionAttachment.readTextChunk (any committed store file, despite the name). Hosts
// that answer it advertise AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY.

import {
  attachmentTextChunkSchema,
  type AttachmentTextRequest
} from '../attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../file-content/file-range-read'

// A multiple of 3, so every full chunk's base64 joins the next one without padding.
const CHUNK_BYTES = Math.floor(MAX_FILE_RANGE_READ_BYTES / 3) * 3
/** Base64 characters in one full range: a stride at which joined ranges split back into decodable parts. */
export const ATTACHMENT_RANGE_BASE64_CHARS = (CHUNK_BYTES / 3) * 4

export class AttachmentOverSizeLimitError extends Error {}

export type AttachmentRangeReadOptions = {
  /** Number of ranges kept in flight at once; defaults to 1 (sequential). */
  concurrency?: number
  /** Start with one range in flight and use `concurrency` only while the last range arrived faster than this:
   *  a queued reply shares its request's deadline, which a slow link cannot meet for two. */
  slowRangeMs?: number
}

/** The file's ranges as base64, in order, every one pinned to the first one's snapshot. */
export async function* attachmentBase64Ranges(
  read: (request: AttachmentTextRequest) => Promise<unknown>,
  path: string,
  maxBytes: number,
  options?: AttachmentRangeReadOptions
): AsyncGenerator<{ base64: string; offset: number; size: number }> {
  const rawConcurrency = options?.concurrency ?? 1
  const concurrency = Number.isFinite(rawConcurrency) ? Math.max(1, Math.floor(rawConcurrency)) : 1
  // A one-byte probe learns the size, so a file over the cap costs no real range.
  const { size, snapshot } = attachmentTextChunkSchema.parse(
    await read({ path, offset: 0, length: 1 })
  )
  if (size > maxBytes) {
    throw new AttachmentOverSizeLimitError()
  }
  type PendingRange = {
    offset: number
    launchedAt: number
    arrivedAt: number
    promise: Promise<unknown>
  }
  const slowRangeMs = options?.slowRangeMs
  const pending: PendingRange[] = []
  let nextOffset = 0
  let window = slowRangeMs === undefined ? concurrency : 1
  let previousArrivedAt = -Infinity
  const launchRead = (offset: number): PendingRange => {
    const range: PendingRange = {
      offset,
      launchedAt: performance.now(),
      arrivedAt: 0,
      promise: read({ path, offset, length: CHUNK_BYTES, expectedSnapshot: snapshot })
    }
    // The rejection handler also suppresses unhandled rejections if a later prefetched range fails
    // while an earlier one is awaited.
    void range.promise.then(
      () => {
        range.arrivedAt = performance.now()
      },
      () => {}
    )
    return range
  }
  const fillWindow = (): void => {
    while (nextOffset < size && pending.length < window) {
      pending.push(launchRead(nextOffset))
      nextOffset += CHUNK_BYTES
    }
  }
  fillWindow()
  while (pending.length > 0) {
    const current = pending.shift()!
    const chunk = attachmentTextChunkSchema.parse(await current.promise)
    // The host refuses a changed file per range; these guard a host that never reaches the end.
    if (
      chunk.snapshot !== snapshot ||
      chunk.contentBase64.length !== Math.ceil(chunk.bytesRead / 3) * 4 ||
      current.offset + chunk.bytesRead > size ||
      chunk.eof !== (current.offset + chunk.bytesRead === size) ||
      (!chunk.eof && chunk.bytesRead !== CHUNK_BYTES)
    ) {
      throw new Error('Attachment changed while it was loading.')
    }
    if (slowRangeMs !== undefined) {
      // Time spent queued behind the previous range is not this range's own pace.
      const serviceMs = current.arrivedAt - Math.max(current.launchedAt, previousArrivedAt)
      previousArrivedAt = Math.max(previousArrivedAt, current.arrivedAt)
      window = serviceMs < slowRangeMs ? concurrency : 1
    }
    yield { base64: chunk.contentBase64, offset: current.offset + chunk.bytesRead, size }
    fillWindow()
  }
}

/** The whole file as base64 with its pinned snapshot; null when over `maxBytes`. */
export async function readAttachmentBase64SnapshotInRanges(
  read: (request: AttachmentTextRequest) => Promise<unknown>,
  path: string,
  maxBytes: number,
  options?: AttachmentRangeReadOptions
): Promise<{ base64: string; snapshot: string } | null> {
  let snapshot = ''
  const parts: string[] = []
  try {
    for await (const range of attachmentBase64Ranges(
      async (request) => {
        const result = await read(request)
        if (!snapshot && request.offset === 0 && request.length === 1) {
          snapshot = attachmentTextChunkSchema.parse(result).snapshot
        }
        return result
      },
      path,
      maxBytes,
      options
    )) {
      parts.push(range.base64)
    }
  } catch (error) {
    if (error instanceof AttachmentOverSizeLimitError) {
      return null
    }
    throw error
  }
  return { base64: parts.join(''), snapshot }
}

/** The whole file as base64; null when over `maxBytes`. */
export async function readAttachmentBase64InRanges(
  read: (request: AttachmentTextRequest) => Promise<unknown>,
  path: string,
  maxBytes: number,
  options?: AttachmentRangeReadOptions
): Promise<string | null> {
  const result = await readAttachmentBase64SnapshotInRanges(read, path, maxBytes, options)
  return result === null ? null : result.base64
}
