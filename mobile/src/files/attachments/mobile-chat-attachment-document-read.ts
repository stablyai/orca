import {
  attachmentTextChunkSchema,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { nativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { isMarkdownPath } from '../explorer/file-tree'

export function mobileChatAttachmentPreviewKind(path: string) {
  const kind = nativeChatAttachmentPreviewKind(path)
  if (kind !== 'text') {
    return kind
  }
  if (classifyMobileArtifact(path) === 'html') {
    return 'html'
  }
  return isMarkdownPath(path) ? 'markdown' : 'text'
}

/** Match the workspace file preview budget so larger document attachments preview cleanly too. */
const MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES = 512 * 1024

export type MobileChatAttachmentDocumentContent = {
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

export async function readMobileChatAttachmentDocument(
  read: AttachmentTextRead,
  path: string,
  signal?: AbortSignal
): Promise<MobileChatAttachmentDocumentContent> {
  let joined: Uint8Array | undefined
  let offset = 0
  let size = 0
  let snapshot: string | undefined
  let eof = false

  do {
    signal?.throwIfAborted()
    const length = Math.min(
      MAX_FILE_RANGE_READ_BYTES,
      MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES - offset
    )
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
    // The preview cap is two full ranges, so only the second read needs a copy.
    if (joined) {
      const combined = new Uint8Array(offset + bytes.length)
      combined.set(joined)
      combined.set(bytes, offset)
      joined = combined
    } else {
      joined = bytes
    }
    offset += bytes.length
    // Oversized HTML goes straight to paged source, so don't fetch a second preview chunk.
    if (
      eof ||
      (size > MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES && classifyMobileArtifact(path) === 'html')
    ) {
      break
    }
  } while (offset < MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES)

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
