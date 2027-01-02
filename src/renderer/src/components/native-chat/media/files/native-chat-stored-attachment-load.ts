import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '#shared/agent-session/agent-session-attachments'
import { attachmentBase64Ranges } from '#shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextBytes } from '#shared/attachment-text/attachment-text-source'
import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import type { NativeChatAttachmentPreviewKind } from '#shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'

// The editor pages CSVs past this size; a larger one opens as paged text instead of a grid.
const CSV_GRID_MAX_BYTES = 1024 * 1024

/** The stored attachment's base64 ranges as read; each decodes alone, so Save writes them as they are. */
export async function* storedRanges(
  path: string,
  target: RuntimeClientTarget | null,
  maxBytes: number,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void = () => {},
  stagedScope?: string
): AsyncGenerator<string> {
  const read = createChatAttachmentReader(target, undefined, stagedScope)
  for await (const range of attachmentBase64Ranges(
    (request) => read(request, signal),
    path,
    maxBytes
  )) {
    onProgress(range.offset, range.size)
    yield range.base64
  }
}

export type LoadedAttachment = {
  ranges: string[]
  size: number
  mediaUrl: string | null
  csv: string | null
  /** Whole base64, for the image and PDF viewers. */
  content: string
}

export async function loadStoredAttachment(
  path: string,
  kind: NativeChatAttachmentPreviewKind,
  target: RuntimeClientTarget | null,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void,
  stagedScope?: string
): Promise<LoadedAttachment> {
  // Players and the grid need bytes; each range is decoded as it arrives, not in one pass at the end.
  const parts: Uint8Array<ArrayBuffer>[] = []
  const ranges: string[] = []
  let size = 0
  const maxBytes = kind === 'csv' ? CSV_GRID_MAX_BYTES : AGENT_SESSION_ATTACHMENT_MAX_BYTES
  const whole = kind === 'image' || kind === 'pdf'
  for await (const range of storedRanges(
    path,
    target,
    maxBytes,
    signal,
    (bytes, total) => {
      size = total
      onProgress(bytes, total)
    },
    stagedScope
  )) {
    ranges.push(range)
    if (!whole) {
      parts.push(attachmentTextBytes(range))
    }
  }
  const blob = new Blob(parts, { type: filePreviewForPath(path)?.mimeType })
  const csv = kind === 'csv' ? await blob.text() : null
  signal.throwIfAborted()
  return {
    // Image and PDF viewers take one string; Save splits it back at range boundaries.
    ranges: whole ? [] : ranges,
    size,
    mediaUrl: kind === 'audio' || kind === 'video' ? URL.createObjectURL(blob) : null,
    csv,
    content: whole ? ranges.join('') : ''
  }
}
