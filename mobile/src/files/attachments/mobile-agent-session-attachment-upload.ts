import * as z from 'zod'
import {
  agentSessionAttachmentAppends,
  agentSessionAttachmentUploadDestination,
  base64DecodedByteLength,
  type AgentSessionAttachmentUploadCommitResult
} from '../../../../src/shared/agent-session/agent-session-attachments'
import { agentSessionAttachmentByteAppends } from './mobile-attachment-byte-appends'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const storedAttachmentSchema = z.looseObject({
  path: z.string(),
  name: z.string(),
  byteLength: z.number()
})

const uploadSlotSchema = z.looseObject({
  uploadId: z.string(),
  committed: storedAttachmentSchema.optional()
})

const attachmentUploadStart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-start',
    method: 'agentSessionAttachment.uploadStart',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-upload-slot', uploadSlotSchema)
  })
)

const attachmentUploadAppend = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-append',
    method: 'agentSessionAttachment.uploadAppend',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-chunk-appended', z.unknown())
  })
)

const attachmentUploadCommit = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-commit',
    method: 'agentSessionAttachment.uploadCommit',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-stored', storedAttachmentSchema)
  })
)

/** Its own outcome is discarded: the failure that brought the caller here is the one to report. */
const attachmentUploadAbort = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session-attachment.upload-abort-or-skip',
    method: 'agentSessionAttachment.uploadAbort',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-attachment-upload-aborted', z.unknown())
  })
)

type AttachmentAppend = { offset: number; contentBase64: string }

type MobileAgentSessionAttachmentRpcSender = Parameters<typeof attachmentUploadStart.request>[0]

export async function uploadMobileAgentSessionAttachment(
  client: MobileAgentSessionAttachmentRpcSender,
  args: { sessionId: string; name: string; base64: string; pasteId?: string },
  onAbortFailure?: (abort: () => Promise<unknown>) => void
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadAppends(
    client,
    {
      sessionId: args.sessionId,
      name: args.name,
      byteLength: base64DecodedByteLength(args.base64),
      pasteId: args.pasteId
    },
    agentSessionAttachmentAppends(args.base64),
    onAbortFailure
  )
}

/** Streams a picked file from its source, so the phone never holds more than one append of it. */
export async function uploadMobileAgentSessionAttachmentBytes(
  client: MobileAgentSessionAttachmentRpcSender,
  args: { sessionId: string; name: string; byteLength: number; bytes: AsyncIterable<Uint8Array> }
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadAppends(
    client,
    { sessionId: args.sessionId, name: args.name, byteLength: args.byteLength },
    agentSessionAttachmentByteAppends(args.bytes)
  )
}

async function uploadAppends(
  client: MobileAgentSessionAttachmentRpcSender,
  start: { sessionId: string; name: string; byteLength: number; pasteId?: string },
  appends: Iterable<AttachmentAppend> | AsyncIterable<AttachmentAppend>,
  onAbortFailure?: (abort: () => Promise<unknown>) => void
): Promise<AgentSessionAttachmentUploadCommitResult> {
  // Phone pastes share a reconnect budget outside the individual requests.
  const options = start.pasteId ? { failWhenDisconnected: true } : undefined
  const { uploadId, committed } = attachmentUploadStart.interpret(
    await attachmentUploadStart.request(
      client,
      {
        ...agentSessionAttachmentUploadDestination(start.sessionId),
        ...(start.pasteId ? { pasteId: start.pasteId } : {}),
        name: start.name,
        byteLength: start.byteLength
      },
      options
    )
  )
  if (start.pasteId && committed) {
    return committed
  }
  try {
    for await (const chunk of appends) {
      attachmentUploadAppend.interpret(
        await attachmentUploadAppend.request(client, { uploadId, ...chunk }, options)
      )
    }
    return attachmentUploadCommit.interpret(
      await attachmentUploadCommit.request(client, { uploadId }, options)
    )
  } catch (error) {
    const abort = () => attachmentUploadAbort.request(client, { uploadId }, options)
    await abort().catch(() => onAbortFailure?.(abort))
    throw error
  }
}
