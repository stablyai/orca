// Main pumps client-local attachment bytes into the paired server store; the renderer receives only server paths.

import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { lstat } from '../../filesystem/asar-transparent-fs'
import {
  AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionAttachmentUploadDestination,
  agentSessionPastedImageName,
  type AgentSessionAttachmentClipboardTarget,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadCommitResult,
  type AgentSessionAttachmentUploadStartResult,
  type AgentSessionAttachmentUploadTarget
} from '../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
  AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW,
  createAttachmentChunkPipeline,
  mapWithAttachmentConcurrency
} from '../../../shared/agent-session/agent-session-attachment-upload-pipeline'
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

type UploadContext = AgentSessionAttachmentUploadTarget & {
  userDataPath: string
  signal?: AbortSignal
}

async function callAttachmentMethod<TResult>(
  context: UploadContext,
  method: string,
  params: unknown,
  onDispatched?: () => void
): Promise<TResult> {
  if (isRuntimeEnvironmentManuallyDisconnected(context.environmentId)) {
    throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
  }
  const response = await callRuntimeEnvironment(
    context.userDataPath,
    context.environmentId,
    method,
    params,
    ATTACHMENT_CALL_TIMEOUT_MS,
    context.expectedEnvironmentPairingRevision,
    undefined,
    {
      expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
      signal: context.signal,
      onDispatched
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
  abort?: boolean,
  onDispatched?: () => void
) => Promise<unknown>

function environmentCall(context: UploadContext): AgentSessionAttachmentCall {
  return (method, params, abort, onDispatched) =>
    callAttachmentMethod(
      abort ? { ...context, signal: undefined } : context,
      method,
      params,
      onDispatched
    )
}

/** Abort failed transfers so the server frees their slots and part files. */
async function uploadAttachment(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  file: { name: string; byteLength: number },
  writeBody: (
    appendSlice: (contentBase64: string, offset: number) => Promise<void>
  ) => Promise<void>,
  pipelined = false
): Promise<AgentSessionAttachmentUploadCommitResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadStart's handler returns this shape.
  const { uploadId } = (await call('agentSessionAttachment.uploadStart', {
    ...agentSessionAttachmentUploadDestination(sessionId),
    name: file.name,
    byteLength: file.byteLength
  })) as AgentSessionAttachmentUploadStartResult
  const pipeline = createAttachmentChunkPipeline(
    pipelined ? AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW : 1
  )
  try {
    await writeBody((contentBase64, offset) =>
      pipeline.enqueue((onDispatched) =>
        call(
          'agentSessionAttachment.uploadAppend',
          { uploadId, offset, contentBase64 },
          false,
          onDispatched
        )
      )
    )
    await pipeline.flush()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: uploadCommit's handler returns this shape.
    return (await call('agentSessionAttachment.uploadCommit', {
      uploadId
    })) as AgentSessionAttachmentUploadCommitResult
  } catch (error) {
    await call('agentSessionAttachment.uploadAbort', { uploadId }, true).catch(() => {})
    await pipeline.settlePending()
    throw error
  }
}

/** A buffer into a chat's store on the host `call` reaches, in the chunks a paste uses. */
export function uploadBufferWith(
  call: AgentSessionAttachmentCall,
  sessionId: string,
  name: string,
  buffer: Buffer,
  signal?: AbortSignal,
  pipelined = false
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
        signal?.throwIfAborted()
        const slice = buffer.subarray(offset, offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES)
        await appendSlice(slice.toString('base64'), offset)
      }
    },
    pipelined
  )
}

export function uploadBufferToAgentSessionAttachments(
  context: UploadContext,
  name: string,
  buffer: Buffer
): Promise<AgentSessionAttachmentUploadCommitResult> {
  return uploadBufferWith(
    environmentCall(context),
    context.sessionId,
    name,
    buffer,
    context.signal,
    context.pipelined === true
  )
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

type ExternalPathUploadOutcome =
  | { kind: 'uploaded'; sourcePath: string; path: string }
  | {
      kind: 'skipped'
      sourcePath: string
      reason: AgentSessionAttachmentPathUploadResult['skipped'][number]['reason']
    }
  | { kind: 'failed'; sourcePath: string; reason: string }

async function uploadOneExternalPath(
  context: UploadContext,
  sourcePath: string
): Promise<ExternalPathUploadOutcome> {
  context.signal?.throwIfAborted()
  // Reject folders before staging walks and opens their contents.
  if (await isDirectory(sourcePath)) {
    return { kind: 'skipped', sourcePath, reason: 'unsupported' }
  }
  const staged = await stageOneSourceForRuntimeUpload(sourcePath, 0, {
    nameExtensionlessImages: true
  })
  if (staged.status === 'skipped') {
    return { kind: 'skipped', sourcePath, reason: staged.reason }
  }
  if (staged.status === 'failed') {
    return { kind: 'failed', sourcePath, reason: staged.reason }
  }
  const entry = staged.entries[0]
  if (staged.kind !== 'file' || !entry || entry.kind !== 'file') {
    return { kind: 'skipped', sourcePath, reason: 'unsupported' }
  }
  if (entry.byteLength > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
    return {
      kind: 'failed',
      sourcePath,
      reason:
        `'${basename(sourcePath)}' is ${formatByteCeiling(entry.byteLength)}, over the ` +
        `${formatByteCeiling(AGENT_SESSION_ATTACHMENT_MAX_BYTES)} chat attachment limit`
    }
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
      context.pipelined === true
    )
    return { kind: 'uploaded', sourcePath, path: stored.path }
  } catch (error) {
    if (context.signal?.aborted) {
      throw error
    }
    return {
      kind: 'failed',
      sourcePath,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

/** Upload files concurrently while preserving input order; folders are unsupported. */
export async function uploadExternalPathsToAgentSessionAttachments(
  context: UploadContext,
  paths: readonly string[]
): Promise<AgentSessionAttachmentPathUploadResult> {
  const outcomes = await mapWithAttachmentConcurrency(
    paths,
    AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY,
    (sourcePath) => uploadOneExternalPath(context, sourcePath),
    context.signal
  )
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  for (const [inputIndex, outcome] of outcomes.entries()) {
    if (outcome.kind === 'uploaded') {
      result.uploaded.push({ sourcePath: outcome.sourcePath, path: outcome.path, inputIndex })
    } else if (outcome.kind === 'skipped') {
      result.skipped.push({ sourcePath: outcome.sourcePath, reason: outcome.reason, inputIndex })
    } else {
      result.failed.push({ sourcePath: outcome.sourcePath, reason: outcome.reason, inputIndex })
    }
  }
  return result
}
