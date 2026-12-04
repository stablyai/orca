import { readAttachmentBase64InRanges } from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import { isChatAttachmentStorePath } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { attachmentTextChunkSchema } from '../../../../../../shared/attachment-text/attachment-text-source'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { createChatAttachmentReader } from '../text/native-chat-text-attachment-read'

/** A loaded attachment: base64 bytes, decoded text, or a URL its viewer streams by range. */
export type NativeChatAttachmentFile =
  | { kind: 'base64'; base64: string; size: number }
  | { kind: 'text'; text: string; size: number }
  | { kind: 'url'; url: string; size: number }

export class NativeChatAttachmentTooLargeError extends Error {}

/** Reads one attachment from the host that holds it: the chat store by RPC, any other path as a chat file. */
export async function readNativeChatAttachmentFile(
  path: string,
  context: RuntimeFileOperationArgs,
  signal: AbortSignal,
  onProgress: (bytes: number, total: number) => void
): Promise<NativeChatAttachmentFile> {
  if (isChatAttachmentStorePath(path)) {
    const read = createChatAttachmentReader(context.target)
    let loaded = 0
    const base64 = await readAttachmentBase64InRanges(
      async (request) => {
        const chunk = attachmentTextChunkSchema.parse(await read(request, signal))
        loaded += request.offset === 0 && request.length === 1 ? 0 : chunk.bytesRead
        onProgress(loaded, chunk.size)
        return chunk
      },
      path,
      AGENT_SESSION_ATTACHMENT_MAX_BYTES
    )
    if (base64 === null) {
      throw new NativeChatAttachmentTooLargeError()
    }
    return { kind: 'base64', base64, size: loaded }
  }
  const result = await readRuntimeFileContent({
    target: context.target,
    filePath: path,
    relativePath: getRelativePathInsideWorktree(context.worktreePath, path) ?? undefined,
    worktreeId: context.worktreeId ?? undefined,
    connectionId: context.connectionId,
    expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
    access: userNamedFileAccess(),
    pageOversizedBinary: true,
    wakeWslDistro: true
  })
  signal.throwIfAborted()
  if (result.mediaUrl) {
    return { kind: 'url', url: result.mediaUrl, size: result.size ?? 0 }
  }
  return result.isBinary
    ? { kind: 'base64', base64: result.content, size: Math.floor((result.content.length * 3) / 4) }
    : { kind: 'text', text: result.content, size: result.content.length }
}

export function nativeChatAttachmentBytes(file: NativeChatAttachmentFile): Uint8Array<ArrayBuffer> {
  if (file.kind === 'text') {
    return new TextEncoder().encode(file.text)
  }
  if (file.kind === 'url') {
    throw new Error('A streamed attachment has no bytes in memory')
  }
  const binary = atob(file.base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}
