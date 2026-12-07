import {
  attachmentTextChunkSchema,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'

/** Match the workspace file preview budget so larger Markdown attachments preview cleanly too. */
export const MOBILE_MARKDOWN_ATTACHMENT_MAX_BYTES = 512 * 1024

export type MobileChatAttachmentMarkdownContent = {
  content: string
  truncated: boolean
  byteLength: number
  loadedBytes: number
}

function trimIncompleteTrailingUtf8(bytes: Uint8Array): Uint8Array {
  let index = bytes.length - 1
  let continuations = 0
  while (index >= 0 && continuations < 3 && (bytes[index]! & 0xc0) === 0x80) {
    index -= 1
    continuations += 1
  }
  if (index < 0) {
    return bytes
  }
  const lead = bytes[index]!
  const expectedLength =
    (lead & 0x80) === 0
      ? 1
      : (lead & 0xe0) === 0xc0
        ? 2
        : (lead & 0xf0) === 0xe0
          ? 3
          : (lead & 0xf8) === 0xf0
            ? 4
            : 1
  return continuations + 1 < expectedLength ? bytes.subarray(0, index) : bytes
}

/**
 * Read up to `maxBytes` of a Markdown chat attachment starting directly at offset 0 so documents
 * up to one range chunk (256 KiB) land in a single round trip without a separate size probe.
 */
export async function readMobileChatAttachmentMarkdown(
  read: AttachmentTextRead,
  path: string,
  signal?: AbortSignal,
  maxBytes = MOBILE_MARKDOWN_ATTACHMENT_MAX_BYTES
): Promise<MobileChatAttachmentMarkdownContent> {
  const parts: Uint8Array[] = []
  let offset = 0
  let size = 0
  let snapshot: string | undefined
  let eof = false

  while (offset < maxBytes) {
    signal?.throwIfAborted()
    const length = Math.min(MAX_FILE_RANGE_READ_BYTES, maxBytes - offset)
    const parsed = attachmentTextChunkSchema.safeParse(
      await read(
        {
          path,
          offset,
          length,
          ...(snapshot ? { expectedSnapshot: snapshot } : {})
        },
        signal
      )
    )
    signal?.throwIfAborted()
    if (!parsed.success) {
      throw new Error('Unreadable attachment reply. Try again.')
    }
    const reply = parsed.data
    const bytes = decodeCanonicalBase64Bytes(reply.contentBase64)
    if (!bytes) {
      throw new Error('Unreadable attachment reply. Try again.')
    }
    const expectedBytes = Math.min(length, reply.size - offset)
    if (
      bytes.length !== reply.bytesRead ||
      bytes.length !== expectedBytes ||
      offset + bytes.length > reply.size ||
      reply.eof !== (offset + bytes.length === reply.size) ||
      (!bytes.length && !reply.eof) ||
      (snapshot !== undefined && (snapshot !== reply.snapshot || size !== reply.size))
    ) {
      throw new Error('Attachment changed or its reply was incomplete. Close it and try again.')
    }
    snapshot = reply.snapshot
    size = reply.size
    eof = reply.eof
    if (bytes.length > 0) {
      parts.push(bytes)
      offset += bytes.length
    }
    if (eof) {
      break
    }
  }

  const joined = new Uint8Array(offset)
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.length
  }
  const truncated = !eof && offset < size
  const slice = truncated ? trimIncompleteTrailingUtf8(joined) : joined
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(slice)
  } catch {
    throw new Error('This file cannot be previewed as text. Save it to open it in another app.')
  }
  if (content.includes('\0')) {
    throw new Error('This file cannot be previewed as text. Save it to open it in another app.')
  }
  return {
    content,
    truncated,
    byteLength: size,
    loadedBytes: slice.byteLength
  }
}
