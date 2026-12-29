import * as z from 'zod'
import {
  attachmentTextChunkSchema,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { nativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { MOBILE_HTML_PREVIEW_MAX_BYTES } from '../preview/mobile-html-page-cache'
import { AttachmentContentError } from './mobile-chat-attachment-errors'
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

/** Markdown's cap, matching the workspace file preview budget. */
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

const documentChunk = attachmentTextChunkSchema.extend({ runtimeId: z.string().optional() })

export type AttachmentDocumentLoad = {
  partial?: { bytes: Uint8Array; offset: number; snapshot: string; runtimeId?: string }
}

export async function readMobileChatAttachmentDocument(
  read: AttachmentTextRead,
  path: string,
  signal?: AbortSignal,
  load: AttachmentDocumentLoad = {}
): Promise<MobileChatAttachmentDocumentContent> {
  const html = classifyMobileArtifact(path) === 'html'
  const limit = html ? MOBILE_HTML_PREVIEW_MAX_BYTES : MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES
  let joined = load.partial?.bytes
  let offset = load.partial?.offset ?? 0
  let size = joined?.length ?? 0
  let snapshot = load.partial?.snapshot
  let runtimeId = load.partial?.runtimeId
  let eof = false

  do {
    signal?.throwIfAborted()
    const length = Math.min(MAX_FILE_RANGE_READ_BYTES, limit - offset)
    const parsed = documentChunk.safeParse(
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
    load.partial = undefined
    if (!parsed.success) {
      throw new AttachmentContentError('Unreadable attachment reply. Try again.')
    }
    const reply = parsed.data
    const bytes = decodeCanonicalBase64Bytes(reply.contentBase64)
    if (!bytes) {
      throw new AttachmentContentError('Unreadable attachment reply. Try again.')
    }
    const expectedBytes = Math.min(length, reply.size - offset)
    if (
      bytes.length !== reply.bytesRead ||
      bytes.length !== expectedBytes ||
      offset + bytes.length > reply.size ||
      reply.eof !== (offset + bytes.length === reply.size) ||
      (!bytes.length && !reply.eof) ||
      (snapshot !== undefined &&
        (snapshot !== reply.snapshot || size !== reply.size || runtimeId !== reply.runtimeId))
    ) {
      throw new AttachmentContentError(
        'Attachment changed or its reply was incomplete. Close it and try again.'
      )
    }
    if (bytes.includes(0)) {
      throw new AttachmentContentError(
        'This file cannot be previewed as text. Save it to open it in another app.'
      )
    }
    runtimeId = reply.runtimeId
    snapshot = reply.snapshot
    size = reply.size
    eof = reply.eof
    // Oversized HTML goes straight to paged source. Otherwise reserve the final size just once.
    if (!joined && !eof && !(html && size > limit)) {
      joined = new Uint8Array(Math.min(size, limit))
    }
    if (joined) {
      joined.set(bytes, offset)
    } else {
      joined = bytes
    }
    offset += bytes.length
    // Reconnects resume the same attachment only if the host confirms its snapshot.
    if (html && !eof && size <= limit) {
      load.partial = { bytes: joined, offset, snapshot, runtimeId }
    }
  } while (!eof && offset < joined.length)

  const truncated = !eof && offset < size
  const slice = truncated ? trimIncompleteTrailingUtf8(joined) : joined
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(slice)
  } catch {
    throw new AttachmentContentError(
      'This file cannot be previewed as text. Save it to open it in another app.'
    )
  }
  return {
    content,
    truncated,
    byteLength: size,
    loadedBytes: slice.byteLength
  }
}
