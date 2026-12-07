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
const ATTACHMENT_RANGE_READ_CONCURRENCY = 4
/** Base64 characters in one full range: a stride at which joined ranges split back into decodable parts. */
export const ATTACHMENT_RANGE_BASE64_CHARS = (CHUNK_BYTES / 3) * 4

export class AttachmentOverSizeLimitError extends Error {}

/** The file's ranges as base64, in order, every one pinned to the first one's snapshot. */
export async function* attachmentBase64Ranges(
  read: (request: AttachmentTextRequest) => Promise<unknown>,
  path: string,
  maxBytes: number
): AsyncGenerator<{ base64: string; offset: number; size: number }> {
  // A one-byte probe learns the size, so a file over the cap costs no real range.
  const { size, snapshot } = attachmentTextChunkSchema.parse(
    await read({ path, offset: 0, length: 1 })
  )
  if (size > maxBytes) {
    throw new AttachmentOverSizeLimitError()
  }
  const pending: { offset: number; promise: Promise<unknown> }[] = []
  let nextOffset = 0
  const fillWindow = (): void => {
    while (nextOffset < size && pending.length < ATTACHMENT_RANGE_READ_CONCURRENCY) {
      const offset = nextOffset
      nextOffset += CHUNK_BYTES
      const promise = read({ path, offset, length: CHUNK_BYTES, expectedSnapshot: snapshot })
      // Attach a separate rejection handler immediately so a later prefetched range failing while
      // an earlier range is still awaited never triggers an unhandled rejection before propagation.
      void promise.catch(() => {})
      pending.push({ offset, promise })
    }
  }
  try {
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
      fillWindow()
      yield { base64: chunk.contentBase64, offset: current.offset + chunk.bytesRead, size }
    }
  } finally {
    // Suppress unhandled rejections from prefetched ranges if the caller stops early or throws.
    for (const item of pending) {
      void item.promise.catch(() => {})
    }
  }
}

/** The whole file as base64; null when over `maxBytes`. */
export async function readAttachmentBase64InRanges(
  read: (request: AttachmentTextRequest) => Promise<unknown>,
  path: string,
  maxBytes: number
): Promise<string | null> {
  const parts: string[] = []
  try {
    for await (const { base64 } of attachmentBase64Ranges(read, path, maxBytes)) {
      parts.push(base64)
    }
  } catch (error) {
    if (error instanceof AttachmentOverSizeLimitError) {
      return null
    }
    throw error
  }
  return parts.join('')
}
