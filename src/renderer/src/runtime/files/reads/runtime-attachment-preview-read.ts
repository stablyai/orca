import type { RuntimeFilePreviewResult } from '../../../../../shared/file-content/runtime-file-read'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../shared/agent-session/agent-session-attachments'
import { AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { readAttachmentBase64InRanges } from '../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { IMAGE_FILE_MIME_TYPES } from '../../../../../shared/file-preview/image-mime-types'
import { filePreviewExtension } from '../../../../../shared/file-preview/file-preview-kind'
import type { AttachmentTextChunk } from '#shared/attachment-text/attachment-text-source'
import { MAX_FILE_RANGE_READ_BYTES } from '#shared/file-content/file-range-read'
import { readChatImageInPieces, type ChatImageRead } from './runtime-chat-image-pieces'
import type { RendererRuntimeFilePreviewResult } from './runtime-paged-file-read'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

type EnvironmentTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>

/** A paired server's stored chat attachment. One reply carries about 3 MB; a larger image is read in
 *  ranges from hosts that offer them, and older hosts keep their size error. */
export async function readRuntimeAttachmentPreview(
  target: EnvironmentTarget,
  path: string,
  pairingRevision: number | undefined,
  chatImage: ChatImageRead | undefined
): Promise<RendererRuntimeFilePreviewResult> {
  // Why: pinned before the first call, so a re-pair cannot move later ranges to another host.
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId,
    pairingRevision
  )
  const options = { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
  const mimeType = IMAGE_FILE_MIME_TYPES[filePreviewExtension(path)]
  if (chatImage && mimeType) {
    let first: AttachmentTextChunk | undefined
    const binaryBytes = await readChatImageInPieces({
      ...chatImage,
      environmentId: target.environmentId,
      maxBytes: AGENT_SESSION_ATTACHMENT_MAX_BYTES,
      readPiece: async (offset, wanted) => {
        const length = Math.min(wanted, MAX_FILE_RANGE_READ_BYTES)
        const piece = await callRuntimeRpc<AttachmentTextChunk>(
          target,
          'agentSessionAttachment.readTextChunk',
          { path, offset, length, ...(first ? { expectedSnapshot: first.snapshot } : {}) },
          { timeoutMs: 60_000, chatImage: true, expectedEnvironmentPairingRevision }
        )
        first ??= piece
        return piece
      },
      // The host refuses a piece of any other version, checked on both sides of its read.
      look: async () => (first ? { size: first.size, mtime: 0, isDirectory: false } : null)
    })
    if (binaryBytes) {
      return { content: '', binaryBytes, isBinary: true, isImage: true, mimeType }
    }
  }
  try {
    return await callRuntimeRpc<RuntimeFilePreviewResult>(
      target,
      'agentSessionAttachment.read',
      { path },
      options
    )
  } catch (error) {
    if (
      !(error instanceof RuntimeRpcCallError && error.message === 'file_too_large') ||
      !mimeType
    ) {
      throw error
    }
    const host = await callRuntimeRpc<RuntimeStatus>(target, 'status.get', undefined, options)
    if (!host.capabilities?.includes(AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY)) {
      throw error
    }
    const content = await readAttachmentBase64InRanges(
      (request) =>
        callRuntimeRpc(target, 'agentSessionAttachment.readTextChunk', request, {
          ...options,
          expectedEnvironmentRuntimeId: host.runtimeId
        }),
      path,
      AGENT_SESSION_ATTACHMENT_MAX_BYTES,
      { concurrency: 2 }
    )
    if (content === null) {
      throw error
    }
    return { content, isBinary: true, isImage: true, mimeType }
  }
}
