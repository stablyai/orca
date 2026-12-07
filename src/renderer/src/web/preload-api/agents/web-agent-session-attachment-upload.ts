import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionAttachmentAppends,
  agentSessionAttachmentUploadDestination,
  agentSessionPastedImageName,
  base64DecodedByteLength,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadTarget
} from '../../../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
  AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW,
  createAttachmentChunkPipeline,
  mapWithAttachmentConcurrency
} from '../../../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import { resolveEnvironment } from '../../runtime/client/web-runtime-session'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const ATTACHMENT_CALL_TIMEOUT_MS = 30_000
const SERVER_CHANGED = 'The paired Orca server changed while the request was in progress.'

/** Pin every chunk to the paste’s server/process; re-pair or process replacement ends the upload, matching desktop. */
async function callPinned<TResult>(
  target: AgentSessionAttachmentUploadTarget,
  method: string,
  params: unknown
): Promise<TResult> {
  const environment = resolveEnvironment(target.environmentId)
  if (
    target.expectedEnvironmentPairingRevision !== undefined &&
    (environment.pairingRevision ?? environment.createdAt) !==
      target.expectedEnvironmentPairingRevision
  ) {
    throw new Error(SERVER_CHANGED)
  }
  const response = await callEnvironmentEnvelope<TResult>(
    environment.id,
    method,
    params,
    ATTACHMENT_CALL_TIMEOUT_MS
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
  appends: AsyncIterable<AttachmentAppend> | Iterable<AttachmentAppend>
): Promise<AgentSessionAttachmentUploadCommitResult> {
  const { uploadId } = await callPinned<{ uploadId: string }>(
    target,
    'agentSessionAttachment.uploadStart',
    {
      ...agentSessionAttachmentUploadDestination(target.sessionId),
      name: file.name,
      byteLength: file.byteLength
    }
  )
  const pipeline = createAttachmentChunkPipeline(
    target.pipelined === true ? AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW : 1
  )
  try {
    for await (const chunk of appends) {
      await pipeline.enqueue((onDispatched) => {
        const pending = callPinned(target, 'agentSessionAttachment.uploadAppend', {
          uploadId,
          ...chunk
        })
        // callPinned dispatches synchronously onto the shared browser WebSocket before awaiting the reply.
        onDispatched()
        return pending
      })
    }
    await pipeline.flush()
    return await callPinned<AgentSessionAttachmentUploadCommitResult>(
      target,
      'agentSessionAttachment.uploadCommit',
      { uploadId }
    )
  } catch (error) {
    await callPinned(target, 'agentSessionAttachment.uploadAbort', { uploadId }).catch(() => {})
    await pipeline.settlePending()
    throw error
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

const MAX_MEGABYTES = AGENT_SESSION_ATTACHMENT_MAX_BYTES / (1024 * 1024)

type BrowserFileUploadOutcome =
  | { kind: 'uploaded'; sourcePath: string; path: string }
  | { kind: 'failed'; sourcePath: string; reason: string }

async function uploadOneBrowserFile(
  target: AgentSessionAttachmentUploadTarget,
  sourcePath: string
): Promise<BrowserFileUploadOutcome> {
  const file = readBrowserAttachmentFile(sourcePath)
  if (!file) {
    return { kind: 'failed', sourcePath, reason: 'Attach the file again.' }
  }
  if (file.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    return {
      kind: 'failed',
      sourcePath,
      reason: `'${file.name}' is over the ${MAX_MEGABYTES} MB chat attachment limit`
    }
  }
  try {
    const stored = await uploadWebAgentSessionAttachment(
      target,
      { name: file.name, byteLength: file.size },
      browserFileAppends(file)
    )
    return { kind: 'uploaded', sourcePath, path: stored.path }
  } catch (error) {
    return {
      kind: 'failed',
      sourcePath,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

/** Upload picked/dropped file tokens concurrently while preserving input order, matching desktop path uploads. */
export async function uploadBrowserFilesToWebAgentSessionAttachments(
  args: AgentSessionAttachmentUploadTarget & { paths: readonly string[] }
): Promise<AgentSessionAttachmentPathUploadResult> {
  const { paths, ...target } = args
  const outcomes = await mapWithAttachmentConcurrency(
    paths,
    AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
    (sourcePath) => uploadOneBrowserFile(target, sourcePath)
  )
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  for (const [inputIndex, outcome] of outcomes.entries()) {
    if (outcome.kind === 'uploaded') {
      result.uploaded.push({ sourcePath: outcome.sourcePath, path: outcome.path, inputIndex })
    } else {
      result.failed.push({ sourcePath: outcome.sourcePath, reason: outcome.reason, inputIndex })
    }
  }
  return result
}
