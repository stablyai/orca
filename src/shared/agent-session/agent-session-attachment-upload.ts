import {
  agentSessionAttachmentUploadDestination,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult
} from './agent-session-attachments'

export type AgentSessionAttachmentCall = (
  method: string,
  params: unknown,
  abort?: boolean
) => Promise<unknown>

export type AgentSessionPreparedImageSource = {
  path: string
  size: number
  mtime: number
  ctime?: number
}

/** Abort failed transfers so the store frees their slots and part files. */
export async function uploadAgentSessionAttachment(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  file: { name: string; byteLength: number; preparedFor?: AgentSessionPreparedImageSource },
  writeBody: (
    appendSlice: (contentBase64: string, offset: number) => Promise<void>
  ) => Promise<void>
): Promise<AgentSessionAttachmentUploadCommitResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matching uploadStart handler returns this shape.
  const { uploadId } = (await call('agentSessionAttachment.uploadStart', {
    ...agentSessionAttachmentUploadDestination(sessionId),
    name: file.name,
    byteLength: file.byteLength,
    ...(file.preparedFor ? { preparedFor: file.preparedFor } : {})
  })) as AgentSessionAttachmentUploadStartResult
  try {
    await writeBody(async (contentBase64, offset) => {
      await call('agentSessionAttachment.uploadAppend', { uploadId, offset, contentBase64 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matching uploadCommit handler returns this shape.
    return (await call('agentSessionAttachment.uploadCommit', {
      uploadId
    })) as AgentSessionAttachmentUploadCommitResult
  } catch (error) {
    await call('agentSessionAttachment.uploadAbort', { uploadId }, true).catch(() => {})
    throw error
  }
}
