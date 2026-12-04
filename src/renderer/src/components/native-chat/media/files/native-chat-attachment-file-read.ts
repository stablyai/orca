import { attachmentBase64Ranges } from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'

/** A stored attachment's ranges as base64, read from the host whose store holds it. */
export function storedAttachmentRanges(
  path: string,
  target: RuntimeClientTarget | null,
  maxBytes: number,
  signal: AbortSignal
): AsyncGenerator<{ base64: string; offset: number; size: number }> {
  const read = createChatAttachmentReader(target)
  return attachmentBase64Ranges((request) => read(request, signal), path, maxBytes)
}

/** The whole stored attachment as its base64 ranges, each decodable alone; reports bytes read so far. */
export async function readStoredAttachment(
  path: string,
  target: RuntimeClientTarget | null,
  maxBytes: number,
  signal: AbortSignal,
  onRange: (base64: string, offset: number, size: number) => void
): Promise<{ ranges: string[]; size: number }> {
  const ranges: string[] = []
  let size = 0
  for await (const range of storedAttachmentRanges(path, target, maxBytes, signal)) {
    ranges.push(range.base64)
    size = range.size
    onRange(range.base64, range.offset, range.size)
  }
  return { ranges, size }
}

export function base64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}
