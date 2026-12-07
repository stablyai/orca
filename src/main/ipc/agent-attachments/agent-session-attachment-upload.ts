// Main pumps client-local attachment bytes into the paired server store; the renderer receives only server paths.

import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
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
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { callRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { stageOneSourceForRuntimeUpload } from '../filesystem/imports/filesystem-runtime-upload-staging'
import { streamExternalFileSlices } from '../runtime-transfers/runtime-upload-file-stream'
import { formatByteCeiling } from '../runtime-transfers/runtime-import-limits'

const ATTACHMENT_CALL_TIMEOUT_MS = 30_000

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    // The stager reports a path it cannot read with its own reason.
    return false
  }
}

export type AgentSessionAttachmentUploadProgressCallback = (progress: {
  sourcePath: string
  sentBytes: number
  totalBytes: number
}) => void

type UploadContext = AgentSessionAttachmentUploadTarget & {
  userDataPath: string
  signal?: AbortSignal
  onProgress?: AgentSessionAttachmentUploadProgressCallback
}

export type AgentSessionAttachmentCallOptions = {
  abort?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onDispatched?: () => void
}

async function callAttachmentMethod<TResult>(
  context: UploadContext,
  method: string,
  params: unknown,
  options?: AgentSessionAttachmentCallOptions
): Promise<TResult> {
  if (isRuntimeEnvironmentManuallyDisconnected(context.environmentId)) {
    throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
  }
  const response = await callRuntimeEnvironment(
    context.userDataPath,
    context.environmentId,
    method,
    params,
    options?.timeoutMs ?? ATTACHMENT_CALL_TIMEOUT_MS,
    context.expectedEnvironmentPairingRevision,
    undefined,
    {
      expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
      signal: options?.abort ? undefined : (options?.signal ?? context.signal),
      onDispatched: options?.onDispatched
    }
  )
  if (response.ok !== true) {
    throw new Error(response.error.message || response.error.code)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the result type of the agentSessionAttachment.* method it calls, whose server handler returns exactly that shape.
  return response.result as TResult
}

/** One `agentSessionAttachment.*` call on the store's host; `abort` is the cleanup call, sent even
 *  after the transfer's signal fired. */
export type AgentSessionAttachmentCall = (
  method: string,
  params: unknown,
  options?: AgentSessionAttachmentCallOptions
) => Promise<unknown>

function environmentCall(context: UploadContext): AgentSessionAttachmentCall {
  return (method, params, options) => callAttachmentMethod(context, method, params, options)
}

/** Abort failed transfers so the server frees their slots and part files. */
async function uploadAttachment(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  file: { name: string; byteLength: number },
  writeBody: (
    appendSlice: (contentBase64: string, offset: number) => Promise<void>
  ) => Promise<void>,
  options?: {
    signal?: AbortSignal
    pipelinedChunks?: boolean
    slotGate?: AttachmentBatchSlotGate
    onProgress?: (sentBytes: number, totalBytes: number) => void
  }
): Promise<AgentSessionAttachmentUploadCommitResult> {
  const concurrentBatch = Boolean(options?.slotGate)
  const windowSize = options?.pipelinedChunks ? AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW : 1
  const appendTimeoutMs = attachmentUploadTimeoutMs(ATTACHMENT_CALL_TIMEOUT_MS, {
    windowSize,
    concurrentBatch
  })
  const controlTimeoutMs = concurrentBatch ? appendTimeoutMs : ATTACHMENT_CALL_TIMEOUT_MS
  const startUpload = async (): Promise<AgentSessionAttachmentUploadStartResult> =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadStart's handler returns this shape.
    (await call(
      'agentSessionAttachment.uploadStart',
      {
        ...agentSessionAttachmentUploadDestination(sessionId),
        name: file.name,
        byteLength: file.byteLength
      },
      { timeoutMs: controlTimeoutMs }
    )) as AgentSessionAttachmentUploadStartResult
  const { uploadId } = await (options?.slotGate
    ? options.slotGate.acquire(startUpload, options.signal)
    : startUpload())
  let ackedBytes = 0
  options?.onProgress?.(0, file.byteLength)
  const pipeline = createAttachmentChunkPipeline(
    async (contentBase64, offset, onDispatched, chunkSignal) => {
      await call(
        'agentSessionAttachment.uploadAppend',
        { uploadId, offset, contentBase64 },
        { timeoutMs: appendTimeoutMs, signal: chunkSignal, onDispatched }
      )
      ackedBytes = Math.min(file.byteLength, ackedBytes + base64DecodedByteLength(contentBase64))
      options?.onProgress?.(ackedBytes, file.byteLength)
    },
    windowSize,
    options?.signal
  )
  try {
    await writeBody(pipeline.push)
    await pipeline.flush()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadCommit's handler returns this shape.
    return (await call(
      'agentSessionAttachment.uploadCommit',
      { uploadId },
      { timeoutMs: controlTimeoutMs }
    )) as AgentSessionAttachmentUploadCommitResult
  } catch (error) {
    pipeline.cancel(error)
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
  options?: { signal?: AbortSignal; pipelinedChunks?: boolean }
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadAttachment(
    call,
    sessionId,
    { name, byteLength: buffer.byteLength },
    async (appendSlice) => {
      if (buffer.byteLength === 0) {
        await appendSlice('', 0)
        return
      }
      for (
        let offset = 0;
        offset < buffer.byteLength;
        offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
      ) {
        options?.signal?.throwIfAborted()
        const slice = buffer.subarray(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
        await appendSlice(slice.toString('base64'), offset)
      }
    },
    options
  )
}

export function uploadBufferToAgentSessionAttachments(
  context: UploadContext,
  name: string,
  buffer: Buffer
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadBufferWith(environmentCall(context), context.sessionId, name, buffer, {
    signal: context.signal,
    pipelinedChunks: context.pipelinedChunks === true
  })
}

export async function uploadPasteToAgentSessionAttachments(
  target: AgentSessionAttachmentClipboardTarget,
  runtimeEnvironmentId: string,
  userDataPath: string,
  buffer: Buffer,
  name: string = agentSessionPastedImageName(Date.now(), randomUUID())
): Promise<string> {
  const stored = await uploadBufferToAgentSessionAttachments(
    {
      ...target,
      environmentId: await resolveAttachmentEnvironmentId(userDataPath, runtimeEnvironmentId),
      userDataPath
    },
    name,
    buffer
  )
  return stored.path
}

/** The id uploads go to: a selector resolves to its server's id, which the manual-disconnect check
 *  keys on. */
export async function resolveAttachmentEnvironmentId(
  userDataPath: string,
  selector: string
): Promise<string> {
  return (await resolveEnvironment(userDataPath, selector)).id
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
      // Reject folders before staging walks and opens their contents.
      if (await isDirectory(sourcePath)) {
        return () => result.skipped.push({ sourcePath, reason: 'unsupported', sourceIndex })
      }
      const staged = await stageOneSourceForRuntimeUpload(sourcePath, 0, {
        nameExtensionlessImages: true
      })
      if (staged.status === 'skipped') {
        return () => result.skipped.push({ sourcePath, reason: staged.reason, sourceIndex })
      }
      if (staged.status === 'failed') {
        return () => result.failed.push({ sourcePath, reason: staged.reason, sourceIndex })
      }
      const entry = staged.entries[0]
      if (staged.kind !== 'file' || !entry || entry.kind !== 'file') {
        return () => result.skipped.push({ sourcePath, reason: 'unsupported', sourceIndex })
      }
      if (entry.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        return () =>
          result.failed.push({
            sourcePath,
            reason:
              `'${basename(sourcePath)}' is ${formatByteCeiling(entry.byteLength)}, over the ` +
              `${formatByteCeiling(AGENT_SESSION_ATTACHMENT_MAX_BYTES)} chat attachment limit`,
            sourceIndex
          })
      }
      try {
        const stored = await uploadAttachment(
          environmentCall(context),
          context.sessionId,
          { name: staged.name, byteLength: entry.byteLength },
          async (appendSlice) => {
            await streamExternalFileSlices({
              sourceRootPath: sourcePath,
              entryRelativePath: '',
              expected: entry,
              signal: context.signal,
              maxFileBytes: AGENT_SESSION_ATTACHMENT_MAX_BYTES,
              limitLabel: 'chat attachment limit',
              writeSlice: appendSlice
            })
          },
          {
            signal: context.signal,
            pipelinedChunks: context.pipelinedChunks === true,
            slotGate,
            onProgress: context.onProgress
              ? (sentBytes, totalBytes) =>
                  context.onProgress?.({ sourcePath, sentBytes, totalBytes })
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
  for (const apply of record) {
    apply()
  }
  return result
}
