import {
  AttachmentTextSource,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { nativeChatAttachmentPreviewKind } from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { MOBILE_HTML_PREVIEW_MAX_BYTES } from '../preview/mobile-html-page-cache'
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

export async function readMobileChatAttachmentDocument(
  read: AttachmentTextRead,
  path: string,
  signal?: AbortSignal
): Promise<MobileChatAttachmentDocumentContent> {
  const source = new AttachmentTextSource(path, (request) => read(request, signal))
  const isHtml = classifyMobileArtifact(path) === 'html'
  const maxBytes = isHtml ? MOBILE_HTML_PREVIEW_MAX_BYTES : MOBILE_DOCUMENT_ATTACHMENT_MAX_BYTES
  const parts: Uint8Array[] = []
  let offset = 0
  let size = 0
  let eof = false

  do {
    signal?.throwIfAborted()
    const chunk = await source.chunk(offset, Math.min(MAX_FILE_RANGE_READ_BYTES, maxBytes - offset))
    parts.push(chunk.bytes)
    offset += chunk.bytes.length
    size = source.size ?? offset
    eof = chunk.eof
    // Oversized HTML goes straight to paged source, so don't fetch a second preview chunk.
  } while (!eof && offset < maxBytes && !(isHtml && size > maxBytes))

  const joined = new Uint8Array(offset)
  let joinedBytes = 0
  for (const part of parts) {
    joined.set(part, joinedBytes)
    joinedBytes += part.length
  }
  const truncated = !eof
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
