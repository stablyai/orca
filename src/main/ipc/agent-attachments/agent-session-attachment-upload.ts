// Main pumps client-local attachment bytes into the paired server store; the renderer receives only server paths.

import { randomUUID } from 'node:crypto'
import type { CopyTranslate } from '../../../shared/i18n/english-translate'
import { lstat } from '../../filesystem/asar-transparent-fs'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionAttachmentUploadDestination,
  agentSessionPastedImageName,
  base64DecodedByteLength,
  type AgentSessionAttachmentClipboardTarget,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult,
  type AgentSessionAttachmentUploadTarget
} from '../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
  AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW,
  attachmentUploadTimeoutMs,
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline,
  type AttachmentBatchSlotGate
} from '../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import { mapWithConcurrencyUntilFailure } from '../../../shared/concurrency/map-with-concurrency'
import { stageOneSourceForRuntimeUpload } from '../filesystem/imports/filesystem-runtime-upload-staging'
import { streamExternalFileSlices } from '../runtime-transfers/runtime-upload-file-stream'
import {
  ATTACHMENT_STREAM_FRAME_BYTES,
  ATTACHMENT_STREAM_WINDOW_FRAMES
} from '../../../shared/agent-session/agent-session-attachment-upload-stream'
import { uploadOverLimitMessage } from './agent-session-attachment-upload-copy'
import {
  streamAgentSessionAttachmentUpload,
  type AttachmentUploadBody
} from './agent-session-attachment-upload-stream-client'
import {
  ATTACHMENT_CALL_TIMEOUT_MS,
  environmentCall,
  resolveAttachmentEnvironmentId,
  streamedUploadContext,
  type AgentSessionAttachmentCall
} from './agent-session-attachment-environment-call'

export type {
  AgentSessionAttachmentCall,
  AgentSessionAttachmentCallOptions
} from './agent-session-attachment-environment-call'
export { resolveAttachmentEnvironmentId } from './agent-session-attachment-environment-call'

const STREAM_FRAMES = {
  byteLength: ATTACHMENT_STREAM_FRAME_BYTES,
  window: ATTACHMENT_STREAM_WINDOW_FRAMES
}

// The stager reports a path it cannot read with its own reason.
const statSource = (path: string) => lstat(path).catch(() => null)

type UploadContext = AgentSessionAttachmentUploadTarget & {
  userDataPath: string
  signal?: AbortSignal
  translate?: CopyTranslate
  onProgress?: (progress: { sourcePath: string; sentBytes: number; totalBytes: number }) => void
}

type AttachmentUploadOptions = {
  signal?: AbortSignal
  pipelinedChunks?: boolean
  streamedUpload?: UploadContext
  slotGate?: AttachmentBatchSlotGate
  translate?: CopyTranslate
  onProgress?: (sentBytes: number, totalBytes: number) => void
}

/** Abort failed transfers so the server frees their slots and part files. */
async function uploadAttachment(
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadStart's handler returns this shape.
    (await call(
      'agentSessionAttachment.uploadStart',
      { ...agentSessionAttachmentUploadDestination(sessionId), ...file },
      { timeoutMs: controlTimeoutMs }
    )) as AgentSessionAttachmentUploadStartResult
  const { uploadId } = await (options?.slotGate
    ? options.slotGate.acquire(startUpload, options.signal)
    : startUpload())
  let ackedBytes = 0
  options?.onProgress?.(0, file.byteLength)
  const pipeline = options?.streamedUpload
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
    if (options?.streamedUpload) {
      await streamAgentSessionAttachmentUpload(
        options.streamedUpload,
        uploadId,
        file.byteLength,
        writeBody,
        options.onProgress ? (written) => options.onProgress?.(written, file.byteLength) : undefined
      )
    } else if (pipeline) {
      await writeBody(
        (bytes, offset) => pipeline.push(bytes.toString('base64'), offset),
        options?.signal
      )
      await pipeline.flush()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadCommit's handler returns this shape.
    return (await call(
      'agentSessionAttachment.uploadCommit',
      { uploadId },
      { timeoutMs: controlTimeoutMs }
    )) as AgentSessionAttachmentUploadCommitResult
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
  if (buffer.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    return Promise.reject(
      new Error(uploadOverLimitMessage(name, buffer.byteLength, options?.translate))
    )
  }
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

export const uploadBufferToAgentSessionAttachments = (
  context: UploadContext,
  name: string,
  buffer: Buffer
) =>
  uploadBufferWith(environmentCall(context), context.sessionId, name, buffer, {
    signal: context.signal,
    pipelinedChunks: context.pipelinedChunks === true,
    streamedUpload: streamedUploadContext(context),
    translate: context.translate
  })

export async function uploadPasteToAgentSessionAttachments(
  target: AgentSessionAttachmentClipboardTarget,
  runtimeEnvironmentId: string,
  userDataPath: string,
  buffer: Buffer,
  name: string = agentSessionPastedImageName(Date.now(), randomUUID()),
  translate?: CopyTranslate
): Promise<string> {
  const environmentId = await resolveAttachmentEnvironmentId(userDataPath, runtimeEnvironmentId)
  return (
    await uploadBufferToAgentSessionAttachments(
      { ...target, environmentId, userDataPath, translate },
      name,
      buffer
    )
  ).path
}

/** Upload files concurrently while preserving input order; folders are unsupported. */
export async function uploadExternalPathsToAgentSessionAttachments(
  context: UploadContext,
  paths: readonly string[]
): Promise<AgentSessionAttachmentPathUploadResult> {
  context.signal?.throwIfAborted()
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  const slotGate = paths.length > 1 ? createAttachmentBatchSlotGate() : undefined
  const record = await mapWithConcurrencyUntilFailure(
    paths,
    AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
    async (sourcePath, sourceIndex): Promise<() => void> => {
      context.signal?.throwIfAborted()
      // Reject folders and oversize regular files before generic staging walks or caps them at 2 GiB.
      const sourceStat = await statSource(sourcePath)
      if (sourceStat?.isDirectory()) {
        return () => result.skipped.push({ sourcePath, reason: 'unsupported', sourceIndex })
      }
      if (sourceStat?.isFile() && sourceStat.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        const reason = uploadOverLimitMessage(sourcePath, sourceStat.size, context.translate)
        return () =>
          result.failed.push({
            sourcePath,
            reason,
            sourceIndex,
            retryable: false,
            refusalKind: 'over-limit',
            byteLength: sourceStat.size
          })
      }
      const staged = await stageOneSourceForRuntimeUpload(sourcePath, 0, {
        nameExtensionlessImages: true
      })
      if (staged.status === 'skipped') {
        return () => result.skipped.push({ sourcePath, reason: staged.reason, sourceIndex })
      } else if (staged.status === 'failed') {
        return () => result.failed.push({ sourcePath, reason: staged.reason, sourceIndex })
      }
      const entry = staged.entries[0]
      if (staged.kind !== 'file' || entry?.kind !== 'file') {
        return () => result.skipped.push({ sourcePath, reason: 'unsupported', sourceIndex })
      }
      if (entry.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        const reason = uploadOverLimitMessage(sourcePath, entry.byteLength, context.translate)
        return () =>
          result.failed.push({
            sourcePath,
            reason,
            sourceIndex,
            retryable: false,
            refusalKind: 'over-limit',
            byteLength: entry.byteLength
          })
      }
      try {
        const stored = await uploadAttachment(
          environmentCall(context),
          context.sessionId,
          { name: staged.name, byteLength: entry.byteLength },
          (writeSlice, signal, streamed) =>
            streamExternalFileSlices({
              sourceRootPath: sourcePath,
              entryRelativePath: '',
              expected: entry,
              signal,
              frames: streamed ? STREAM_FRAMES : undefined,
              maxFileBytes: AGENT_SESSION_ATTACHMENT_MAX_BYTES,
              limitLabel: 'chat attachment limit',
              writeSlice
            }),
          {
            signal: context.signal,
            pipelinedChunks: context.pipelinedChunks === true,
            streamedUpload: streamedUploadContext(context),
            slotGate,
            onProgress: context.onProgress
              ? (s, t) => context.onProgress?.({ sourcePath, sentBytes: s, totalBytes: t })
              : undefined
          }
        )
        return () => result.uploaded.push({ sourcePath, path: stored.path, sourceIndex })
      } catch (error) {
        if (context.signal?.aborted) {
          throw error
        }
        const reason = error instanceof Error ? error.message : String(error)
        return () => result.failed.push({ sourcePath, reason, sourceIndex })
      }
    }
  )
  record.forEach((apply) => apply())
  return result
}
