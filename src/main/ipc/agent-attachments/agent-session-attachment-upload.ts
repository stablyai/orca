// Main pumps client-local attachment bytes into the paired server store; the renderer receives only server paths.

import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { randomUUID } from 'node:crypto'
import type { CopyTranslate } from '#shared/i18n/english-translate'
import { wslFileDistro, wslReader } from '../../wsl/filesystem/wsl-unc-read-limit'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionAttachmentUploadDestination,
  agentSessionPastedImageName,
  base64DecodedByteLength,
  type AgentSessionAttachmentClipboardTarget,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadTarget
} from '#shared/agent-session/agent-session-attachments'
import {
  AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
  AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW,
  attachmentUploadTimeoutMs,
  createAttachmentBatchSlotGate,
  createAttachmentChunkPipeline,
  type AttachmentBatchSlotGate
} from '#shared/agent-session/agent-session-attachment-upload-pipeline'
import { openAttachmentUploadPacer } from '#shared/agent-session/agent-session-attachment-upload-pacer'
import { createHostUploadLimit } from '#shared/file-access/wsl-read-limit'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { stageOneSourceForRuntimeUpload } from '../filesystem/imports/filesystem-runtime-upload-staging'
import { streamExternalFileSlices } from '../runtime-transfers/runtime-upload-file-stream'
import {
  ATTACHMENT_STREAM_FRAME_BYTES,
  ATTACHMENT_STREAM_WINDOW_FRAMES
} from '#shared/agent-session/agent-session-attachment-upload-stream'
import { errorMessage } from '#shared/errors/error-message'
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

export type { AgentSessionAttachmentCall } from './agent-session-attachment-environment-call'
export { resolveAttachmentEnvironmentId } from './agent-session-attachment-environment-call'

const STREAM_FRAMES = {
  byteLength: ATTACHMENT_STREAM_FRAME_BYTES,
  window: ATTACHMENT_STREAM_WINDOW_FRAMES
}

type UploadContext = AgentSessionAttachmentUploadTarget & {
  userDataPath: string
  signal?: AbortSignal
  translate?: CopyTranslate
  onProgress?: (progress: { sourcePath: string; sentBytes: number; totalBytes: number }) => void
}

type AttachmentUploadOptions = {
  environmentId?: string
  signal?: AbortSignal
  pipelinedChunks?: boolean
  streamedUpload?: UploadContext
  slotGate?: AttachmentBatchSlotGate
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
  const pace =
    !options?.streamedUpload && options?.environmentId
      ? openAttachmentUploadPacer(options.environmentId)
      : undefined
  const pipeline = options?.streamedUpload
    ? undefined
    : createAttachmentChunkPipeline(
        async (contentBase64, offset, onDispatched, chunkSignal) => {
          const append = () =>
            call(
              'agentSessionAttachment.uploadAppend',
              { uploadId, offset, contentBase64 },
              { timeoutMs: appendTimeoutMs, signal: chunkSignal, onDispatched }
            )
          await (pace ? pace.run(append, chunkSignal) : append())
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
    pace?.close()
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

const uploadBufferToAgentSessionAttachments = (
  context: UploadContext,
  name: string,
  buffer: Buffer
) =>
  uploadBufferWith(environmentCall(context), context.sessionId, name, buffer, {
    environmentId: context.environmentId,
    signal: context.signal,
    pipelinedChunks: context.pipelinedChunks === true,
    streamedUpload: streamedUploadContext(context)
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

async function mapAttachmentUploads<T>(
  paths: readonly string[],
  upload: (path: string, index: number) => Promise<T>
): Promise<T[]> {
  const limit = AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY
  if (process.platform !== 'win32' || paths.length <= limit) {
    return mapWithConcurrencyUntilFailure(paths, limit, upload)
  }
  type Source = { indexes: number[]; next: number; active: number }
  const groups = new Map<string, Source>()
  for (let i = 0; i < paths.length; i++) {
    if (i > 0 && i % 512 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const key = wslFileDistro(paths[i])?.toLowerCase() ?? ''
    const group = groups.get(key) ?? { indexes: [], next: 0, active: 0 }
    group.indexes.push(i)
    groups.set(key, group)
  }
  if (groups.size === 1) {
    return mapWithConcurrencyUntilFailure(paths, limit, upload)
  }
  // Visit idle sources in order before assigning another worker to a busy distro.
  const ready = Array.from(groups.values())
  const busy = new Set<Source>()
  const results: T[] = []
  let next = 0
  let end = ready.length
  await mapWithConcurrencyUntilFailure(paths, limit, async () => {
    const group = next < end ? ready[next++ % ready.length] : busy.values().next().value!
    const index = group.indexes[group.next++]
    group.active++
    busy.delete(group)
    if (group.next < group.indexes.length) {
      busy.add(group)
    }
    results[index] = await upload(paths[index], index)
    if (--group.active === 0 && busy.delete(group)) {
      ready[end++ % ready.length] = group
    }
  })
  return results
}

// Preserve the original staged-plus-drop budget so concurrent pastes still fit the host.
const withFileSlot = createHostUploadLimit(
  2 * AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
  AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY
)

/** Upload files concurrently while preserving input order; folders are unsupported. */
export async function uploadExternalPathsToAgentSessionAttachments(
  context: UploadContext,
  paths: readonly string[]
): Promise<AgentSessionAttachmentPathUploadResult> {
  context.signal?.throwIfAborted()
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  const slotGate = paths.length > 1 ? createAttachmentBatchSlotGate() : undefined
  const record = await mapAttachmentUploads(
    paths,
    async (sourcePath, sourceIndex): Promise<() => void> => {
      context.signal?.throwIfAborted()
      const read = wslReader(sourcePath, context.signal)
      const staged = await read(() =>
        stageOneSourceForRuntimeUpload(sourcePath, 0, {
          nameExtensionlessImages: true,
          includeFolderEntries: false
        })
      ).catch((error: unknown) => {
        context.signal?.throwIfAborted()
        return { status: 'failed', reason: errorMessage(error) } as const
      })
      if (staged.status === 'skipped') {
        return () => result.skipped.push({ sourcePath, reason: staged.reason, sourceIndex })
      } else if (staged.status === 'failed') {
        return () => result.failed.push({ sourcePath, reason: staged.reason, sourceIndex })
      }
      if (staged.kind === 'directory') {
        return () => result.skipped.push({ sourcePath, reason: 'folder', sourceIndex })
      }
      const entry = staged.entries[0]
      if (entry?.kind !== 'file') {
        return () => result.skipped.push({ sourcePath, reason: 'unsupported', sourceIndex })
      }
      if (entry.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        const reason = uploadOverLimitMessage(sourcePath, entry.byteLength, context.translate)
        return () => result.failed.push({ sourcePath, reason, sourceIndex })
      }
      const send = () =>
        uploadAttachment(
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
            environmentId: context.environmentId,
            signal: context.signal,
            pipelinedChunks: context.pipelinedChunks === true,
            streamedUpload: streamedUploadContext(context),
            slotGate,
            onProgress: context.onProgress
              ? (s, t) => context.onProgress?.({ sourcePath, sentBytes: s, totalBytes: t })
              : undefined
          }
        )
      try {
        const stored = await (process.platform === 'win32'
          ? withFileSlot(context.environmentId, wslFileDistro(sourcePath), send, context.signal)
          : send())
        return () => result.uploaded.push({ sourcePath, path: stored.path, sourceIndex })
      } catch (error) {
        if (context.signal?.aborted) {
          throw error
        }
        const reason = errorMessage(error)
        return () => result.failed.push({ sourcePath, reason, sourceIndex })
      }
    }
  )
  record.forEach((apply) => apply())
  return result
}
