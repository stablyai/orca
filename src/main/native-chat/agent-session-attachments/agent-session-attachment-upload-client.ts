// Copies a file into a chat's attachment store through whatever reaches that store's host.
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  agentSessionAttachmentUploadDestination,
  base64DecodedByteLength,
  type AgentSessionAttachmentUploadCommitResult
} from '#shared/agent-session/agent-session-attachments'
import {
  AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW,
  attachmentUploadTimeoutMs,
  createAttachmentChunkPipeline,
  type AttachmentBatchSlotGate
} from '#shared/agent-session/agent-session-attachment-upload-pipeline'
import { ATTACHMENT_STREAM_FRAME_BYTES } from '#shared/agent-session/agent-session-attachment-upload-stream'

export const ATTACHMENT_CALL_TIMEOUT_MS = 30_000

type AgentSessionAttachmentCallOptions = {
  abort?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onDispatched?: () => void
}

type AgentSessionAttachmentUploadMethod = Extract<
  TypedReplyMethod,
  `agentSessionAttachment.upload${string}`
>

/** One `agentSessionAttachment.*` call on the store's host; `abort` is the cleanup call, sent even
 *  after the transfer's signal fired. */
export type AgentSessionAttachmentCall = <Method extends AgentSessionAttachmentUploadMethod>(
  method: Method,
  params: RpcSendParams<Method>,
  options?: AgentSessionAttachmentCallOptions
) => Promise<unknown>

type WriteSlice = (bytes: Buffer, offset: number) => Promise<void>
export type AttachmentUploadBody = (
  writeSlice: WriteSlice,
  signal?: AbortSignal,
  streamed?: true
) => Promise<unknown>

export type AttachmentBodyStream = (
  uploadId: string,
  size: number,
  writeBody: AttachmentUploadBody,
  onProgress?: (written: number) => void
) => Promise<void>

type AttachmentUploadOptions = {
  signal?: AbortSignal
  pipelinedChunks?: boolean
  /** Sends the body over the host's own socket in place of chunked calls. */
  streamBody?: AttachmentBodyStream
  slotGate?: AttachmentBatchSlotGate
  onProgress?: (sentBytes: number, totalBytes: number) => void
}

/** Abort failed transfers so the server frees their slots and part files. */
export async function uploadAttachment(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  file: { name: string; byteLength: number },
  writeBody: AttachmentUploadBody,
  options?: AttachmentUploadOptions
): Promise<AgentSessionAttachmentUploadCommitResult> {
  const concurrentBatch = Boolean(options?.slotGate)
  const windowSize = options?.pipelinedChunks ? AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW : 1
  const appendTimeoutMs = attachmentUploadTimeoutMs(ATTACHMENT_CALL_TIMEOUT_MS, {
    windowSize,
    concurrentBatch
  })
  const controlTimeoutMs = concurrentBatch ? appendTimeoutMs : ATTACHMENT_CALL_TIMEOUT_MS
  const startUpload = async () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `call` asks the store's host for this method.
    (await call(
      'agentSessionAttachment.uploadStart',
      { ...agentSessionAttachmentUploadDestination(sessionId), ...file },
      { timeoutMs: controlTimeoutMs }
    )) as RpcResultByMethod['agentSessionAttachment.uploadStart']
  const { uploadId } = await (options?.slotGate
    ? options.slotGate.acquire(startUpload, options.signal)
    : startUpload())
  let ackedBytes = 0
  options?.onProgress?.(0, file.byteLength)
  const pipeline = options?.streamBody
    ? undefined
    : createAttachmentChunkPipeline(
        async (contentBase64, offset, onDispatched, chunkSignal) => {
          await call(
            'agentSessionAttachment.uploadAppend',
            { uploadId, offset, contentBase64 },
            { timeoutMs: appendTimeoutMs, signal: chunkSignal, onDispatched }
          )
          ackedBytes = Math.min(
            file.byteLength,
            ackedBytes + base64DecodedByteLength(contentBase64)
          )
          options?.onProgress?.(ackedBytes, file.byteLength)
        },
        windowSize,
        options?.signal
      )
  try {
    if (options?.streamBody) {
      await options.streamBody(
        uploadId,
        file.byteLength,
        writeBody,
        options.onProgress ? (written) => options.onProgress?.(written, file.byteLength) : undefined
      )
    } else if (pipeline) {
      await writeBody(
        (bytes, offset) => pipeline.push(bytes.toString('base64'), offset),
        pipeline.signal
      )
      await pipeline.flush()
    }
    options?.signal?.throwIfAborted()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `call` asks the store's host for this method.
    return (await call(
      'agentSessionAttachment.uploadCommit',
      { uploadId },
      { timeoutMs: controlTimeoutMs }
    )) as RpcResultByMethod['agentSessionAttachment.uploadCommit']
  } catch (error) {
    pipeline?.cancel(error)
    await call('agentSessionAttachment.uploadAbort', { uploadId }, { abort: true }).catch(() => {})
    throw error
  } finally {
    options?.slotGate?.release()
  }
}

/** A buffer into a chat's store on the host `call` reaches, in the chunks a paste uses. */
export function uploadBufferWith(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  name: string,
  buffer: Buffer,
  options?: Omit<AttachmentUploadOptions, 'slotGate'>
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadAttachment(
    call,
    sessionId,
    { name, byteLength: buffer.byteLength },
    async (appendSlice, signal, streamed) => {
      const sliceBytes = streamed
        ? ATTACHMENT_STREAM_FRAME_BYTES
        : AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
      let offset = 0
      do {
        signal?.throwIfAborted()
        await appendSlice(buffer.subarray(offset, offset + sliceBytes), offset)
        offset += sliceBytes
      } while (offset < buffer.byteLength)
    },
    options
  )
}
