import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES,
  agentSessionAttachmentAppends,
  agentSessionAttachmentUploadDestination,
  agentSessionPastedImageName,
  base64DecodedByteLength,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadProgressEvent,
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
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { agentInlineImageMimeType } from '#shared/native-chat/input/composer/agent-inline-image-types'
import { localImageBlobFits } from '@/components/editor/document-images/local-image-src-cache'
import { seedCommittedAttachmentImageBlob } from '@/components/editor/document-images/local-image-src-seed'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import { resolveEnvironment } from '../../runtime/client/web-runtime-session'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'

const ATTACHMENT_CALL_TIMEOUT_MS = 30_000
const SERVER_CHANGED = 'The paired Orca server changed while the request was in progress.'
const activeWebUploads = new Map<string, AbortController>()
const webProgressListeners = new Set<(event: AgentSessionAttachmentUploadProgressEvent) => void>()

export function onWebAgentSessionAttachmentUploadProgress(
  listener: (event: AgentSessionAttachmentUploadProgressEvent) => void
): () => void {
  webProgressListeners.add(listener)
  return () => {
    webProgressListeners.delete(listener)
  }
}

export async function abortWebAgentSessionAttachmentUpload(args: {
  requestId: string
}): Promise<void> {
  activeWebUploads.get(args.requestId)?.abort(new Error('Upload cancelled.'))
}

type AgentSessionAttachmentUploadMethod = Extract<
  TypedReplyMethod,
  `agentSessionAttachment.upload${string}`
>

/** Pin every chunk to the paste’s server/process; re-pair or process replacement ends the upload, matching desktop. */
async function callPinned<Method extends AgentSessionAttachmentUploadMethod>(
  target: AgentSessionAttachmentUploadTarget,
  method: Method,
  params: RpcSendParams<Method>,
  options?: { timeoutMs?: number; signal?: AbortSignal; onDispatched?: () => void }
): Promise<RpcResultByMethod[Method]> {
  const environment = resolveEnvironment(target.environmentId)
  if (
    target.expectedEnvironmentPairingRevision !== undefined &&
    (environment.pairingRevision ?? environment.createdAt) !==
      target.expectedEnvironmentPairingRevision
  ) {
    throw new Error(SERVER_CHANGED)
  }
  const response = await callEnvironmentEnvelope<RpcResultByMethod[Method]>(
    environment.id,
    method,
    params,
    options?.timeoutMs ?? ATTACHMENT_CALL_TIMEOUT_MS,
    undefined,
    undefined,
    undefined,
    options
  )
  // A failure may come from this side and name no server process; a success always names one.
  const runtimeId = response._meta?.runtimeId ?? null
  if ((response.ok || runtimeId !== null) && runtimeId !== target.expectedEnvironmentRuntimeId) {
    throw new Error(SERVER_CHANGED)
  }
  if (!response.ok) {
    throw new Error(response.error.message || response.error.code)
  }
  return response.result
}

type AttachmentAppend = { offset: number; contentBase64: string }

/** Abort only on the original server to release its slot; re-pair refusal leaves cleanup to idle expiry. */
async function uploadWebAgentSessionAttachment(
  target: AgentSessionAttachmentUploadTarget,
  file: { name: string; byteLength: number },
  appends: AsyncIterable<AttachmentAppend> | Iterable<AttachmentAppend>,
  slotGate?: AttachmentBatchSlotGate,
  controls?: { signal?: AbortSignal; onProgress?: (sentBytes: number) => void }
): Promise<AgentSessionAttachmentUploadCommitResult> {
  const signal = controls?.signal
  const cancelled = (): Error =>
    signal?.reason instanceof Error ? signal.reason : new Error('Upload cancelled.')
  if (signal?.aborted) {
    throw cancelled()
  }
  const concurrentBatch = Boolean(slotGate)
  const windowSize = target.pipelinedChunks ? AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW : 1
  const appendTimeoutMs = attachmentUploadTimeoutMs(ATTACHMENT_CALL_TIMEOUT_MS, {
    windowSize,
    concurrentBatch
  })
  const controlTimeoutMs = concurrentBatch ? appendTimeoutMs : ATTACHMENT_CALL_TIMEOUT_MS
  const startUpload = () => {
    if (signal?.aborted) {
      return Promise.reject(cancelled())
    }
    return callPinned(
      target,
      'agentSessionAttachment.uploadStart',
      {
        ...agentSessionAttachmentUploadDestination(target.sessionId),
        name: file.name,
        byteLength: file.byteLength
      },
      { timeoutMs: controlTimeoutMs }
    )
  }
  const { uploadId } = await (slotGate ? slotGate.acquire(startUpload, signal) : startUpload())
  let sentBytes = 0
  const pipeline = createAttachmentChunkPipeline(
    async (contentBase64, offset, onDispatched, chunkSignal) => {
      await callPinned(
        target,
        'agentSessionAttachment.uploadAppend',
        { uploadId, offset, contentBase64 },
        {
          timeoutMs: appendTimeoutMs,
          signal: signal ? AbortSignal.any([signal, chunkSignal]) : chunkSignal,
          onDispatched
        }
      )
      sentBytes = Math.min(file.byteLength, sentBytes + base64DecodedByteLength(contentBase64))
      controls?.onProgress?.(sentBytes)
    },
    windowSize
  )
  const onAbort = (): void => pipeline.cancel(cancelled())
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    if (signal?.aborted) {
      throw cancelled()
    }
    for await (const chunk of appends) {
      if (signal?.aborted) {
        throw cancelled()
      }
      await pipeline.push(chunk.contentBase64, chunk.offset)
    }
    await pipeline.flush()
    return await callPinned(
      target,
      'agentSessionAttachment.uploadCommit',
      { uploadId },
      { timeoutMs: controlTimeoutMs, signal }
    )
  } catch (error) {
    pipeline.cancel(error)
    await callPinned(target, 'agentSessionAttachment.uploadAbort', { uploadId }).catch(() => {})
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    slotGate?.release()
  }
}

/** The browser client's paste into a structured chat: the same store the desktop client uses. */
export async function saveClipboardImageAsWebAgentSessionAttachment(
  contentBase64: string,
  target: AgentSessionAttachmentUploadTarget,
  name: string = agentSessionPastedImageName(Date.now(), createBrowserUuid())
): Promise<string> {
  const stored = await uploadWebAgentSessionAttachment(
    target,
    { name, byteLength: base64DecodedByteLength(contentBase64) },
    agentSessionAttachmentAppends(contentBase64)
  )
  return stored.path
}

// Reads one chunk at a time, so a large file is never held as base64 whole.
async function* browserFileAppends(file: Blob): AsyncGenerator<AttachmentAppend> {
  let offset = 0
  do {
    const slice = file.slice(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
    yield { offset, contentBase64: encodeBase64Bytes(new Uint8Array(await slice.arrayBuffer())) }
    offset += AGENT_SESSION_ATTACHMENT_CHUNK_BYTES
  } while (offset < file.size)
}

const MAX_MEGABYTES = AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES / (1024 * 1024)
// In-flight snapshots share the pinned image budget so concurrent uploads cannot each hold a full one.
let reservedSnapshotBytes = 0

/** Upload picked/dropped file tokens concurrently while preserving input order, matching desktop path uploads. */
export async function uploadBrowserFilesToWebAgentSessionAttachments(
  args: AgentSessionAttachmentUploadTarget & { paths: readonly string[]; requestId?: string }
): Promise<AgentSessionAttachmentPathUploadResult> {
  const { paths, requestId, ...target } = args
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  const slotGate = paths.length > 1 ? createAttachmentBatchSlotGate() : undefined
  const controller = requestId ? new AbortController() : undefined
  if (requestId && controller) {
    activeWebUploads.set(requestId, controller)
  }
  try {
    const record = await mapWithConcurrencyUntilFailure(
      paths,
      AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
      async (sourcePath, sourceIndex): Promise<() => void> => {
        const file = readBrowserAttachmentFile(sourcePath)
        if (!file) {
          return () =>
            result.failed.push({
              sourcePath,
              reason: translate('auto.web.preloadApi.attachFileAgain', 'Attach the file again.'),
              sourceIndex
            })
        }
        if (file.size > AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES) {
          return () =>
            result.failed.push({
              sourcePath,
              reason: translate(
                'auto.web.preloadApi.attachmentOverLimit',
                "'{{fileName}}' is over the {{maxMb}} MB chat attachment limit",
                { fileName: file.name, maxMb: MAX_MEGABYTES }
              ),
              sourceIndex
            })
        }
        let snapshotReservation = 0
        try {
          const environment = resolveEnvironment(target.environmentId)
          const pairingRevision =
            target.expectedEnvironmentPairingRevision ??
            environment.pairingRevision ??
            environment.createdAt
          const imageMimeType = file.size > 0 ? agentInlineImageMimeType(file.name) : null
          // Snapshot seedable images into memory so later disk edits or deletions cannot break the cached blob URL.
          if (imageMimeType && localImageBlobFits('', reservedSnapshotBytes + file.size)) {
            snapshotReservation = file.size
            reservedSnapshotBytes += snapshotReservation
          }
          const imageSnapshot =
            imageMimeType && snapshotReservation > 0
              ? new Blob([await file.arrayBuffer()], { type: imageMimeType })
              : null
          if (imageSnapshot && imageSnapshot.size > AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES) {
            return () =>
              result.failed.push({
                sourcePath,
                reason: translate(
                  'auto.web.preloadApi.attachmentOverLimit',
                  "'{{fileName}}' is over the {{maxMb}} MB chat attachment limit",
                  { fileName: file.name, maxMb: MAX_MEGABYTES }
                ),
                sourceIndex
              })
          }
          const uploadBlob = imageSnapshot ?? file
          const stored = await uploadWebAgentSessionAttachment(
            { ...target, expectedEnvironmentPairingRevision: pairingRevision },
            { name: file.name, byteLength: uploadBlob.size },
            browserFileAppends(uploadBlob),
            slotGate,
            {
              signal: controller?.signal,
              ...(requestId
                ? {
                    onProgress: (sentBytes: number) => {
                      const event = {
                        requestId,
                        sourcePath,
                        sentBytes,
                        totalBytes: uploadBlob.size
                      }
                      for (const listener of webProgressListeners) {
                        listener(event)
                      }
                    }
                  }
                : {})
            }
          )
          if (imageSnapshot) {
            seedCommittedAttachmentImageBlob({
              storedPath: stored.path,
              blob: imageSnapshot,
              environmentId: target.environmentId,
              pairingRevision
            })
          }
          return () => result.uploaded.push({ sourcePath, path: stored.path, sourceIndex })
        } catch (error) {
          const reason = errorMessage(error)
          return () => result.failed.push({ sourcePath, reason, sourceIndex })
        } finally {
          reservedSnapshotBytes -= snapshotReservation
        }
      }
    )
    for (const apply of record) {
      apply()
    }
    return result
  } finally {
    if (requestId && activeWebUploads.get(requestId) === controller) {
      activeWebUploads.delete(requestId)
    }
  }
}
