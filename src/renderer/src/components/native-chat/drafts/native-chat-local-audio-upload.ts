import { basename } from '@/lib/path'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../../shared/file-content/file-range-read'
import {
  CODEX_AUDIO_FILE,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult
} from '../../../../../shared/agent-session/agent-session-attachments'
import { rewriteUploadedStagedInput } from './native-chat-staged-upload-failure'
import type { StagedUploadPrepareControls } from './native-chat-staged-uploads'
import type { NativeChatStagedInput } from './native-chat-draft-attachment-staging'

const local = { kind: 'local' } as const

async function uploadAudio(
  sessionId: string,
  filePath: string,
  controls: StagedUploadPrepareControls
) {
  const access = userNamedFileAccess()
  const { size, isDirectory, mtime } = await window.api.fs.stat({ filePath, access })
  if (
    isDirectory ||
    (size > AGENT_SESSION_ATTACHMENT_MAX_BYTES && /\.(webm|ogg|m4a)$/i.test(filePath))
  ) {
    return null
  }
  if (!size || size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    throw new Error('Choose a nonempty audio file up to 50 MiB.')
  }
  controls.signal?.throwIfAborted()
  const upload = await callRuntimeRpc<AgentSessionAttachmentUploadStartResult>(
    local,
    'agentSessionAttachment.uploadStart',
    { sessionId, name: basename(filePath), byteLength: size }
  )
  try {
    let offset = 0
    let created: number | undefined
    while (offset < size) {
      controls.signal?.throwIfAborted()
      const chunk = await window.api.fs.readFileChunk({
        filePath,
        access,
        offset,
        length: Math.min(size - offset, MAX_FILE_RANGE_READ_BYTES)
      })
      if (!offset) {
        created = chunk.ctime
      }
      if (
        !chunk.bytesRead ||
        chunk.size !== size ||
        chunk.mtime !== mtime ||
        chunk.ctime !== created
      ) {
        throw new Error('The attachment changed during upload.')
      }
      await callRuntimeRpc(local, 'agentSessionAttachment.uploadAppend', {
        ...upload,
        offset,
        contentBase64: chunk.contentBase64
      })
      offset += chunk.bytesRead
      controls.onProgress?.()
    }
    controls.signal?.throwIfAborted()
    const result = await callRuntimeRpc<AgentSessionAttachmentUploadCommitResult>(
      local,
      'agentSessionAttachment.uploadCommit',
      upload
    )
    return result.path
  } catch (error) {
    await callRuntimeRpc(local, 'agentSessionAttachment.uploadAbort', upload).catch(() => {})
    throw error
  }
}

export async function prepareLocalAudio<T extends NativeChatStagedInput>(
  input: T,
  paths: readonly string[],
  sessionId: string,
  controls: StagedUploadPrepareControls
): Promise<T> {
  const uploaded = new Map<string, string>()
  for (const path of paths) {
    if (CODEX_AUDIO_FILE.test(path)) {
      const stored = await uploadAudio(sessionId, path, controls)
      if (stored) {
        uploaded.set(path, stored)
      }
    }
  }
  return uploaded.size
    ? rewriteUploadedStagedInput(input, uploaded, controls.pickedAudio, true)
    : { ...input, pickedAudio: controls.pickedAudio }
}
