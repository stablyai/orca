import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  agentSessionAttachmentAppends,
  agentSessionPastedImageName,
  base64DecodedByteLength,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadTarget
} from '../../../../../shared/agent-session/agent-session-attachments'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { uploadBrowserAgentSessionAttachment } from '@/lib/files/browser-attachment-upload'
import { uploadAgentSessionAttachment } from '../../../../../shared/agent-session/agent-session-attachment-upload'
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

/** The browser client's paste into a structured chat: the same store the desktop client uses. */
export async function saveClipboardImageAsWebAgentSessionAttachment(
  contentBase64: string,
  target: AgentSessionAttachmentUploadTarget,
  name: string = agentSessionPastedImageName(Date.now(), createBrowserUuid())
): Promise<string> {
  const stored = await uploadAgentSessionAttachment(
    (method, params) => callPinned(target, method, params),
    target.sessionId,
    { name, byteLength: base64DecodedByteLength(contentBase64) },
    async (append) => {
      for (const { offset, contentBase64: chunk } of agentSessionAttachmentAppends(contentBase64)) {
        await append(chunk, offset)
      }
    }
  )
  return stored.path
}

const MAX_MEGABYTES = AGENT_SESSION_ATTACHMENT_MAX_BYTES / (1024 * 1024)

/** Upload picked/dropped file tokens to the paired chat store in input order, matching desktop path uploads. */
export async function uploadBrowserFilesToWebAgentSessionAttachments(
  args: AgentSessionAttachmentUploadTarget & { paths: readonly string[] }
): Promise<AgentSessionAttachmentPathUploadResult> {
  const { paths, ...target } = args
  const result: AgentSessionAttachmentPathUploadResult = { uploaded: [], skipped: [], failed: [] }
  for (const sourcePath of paths) {
    const file = readBrowserAttachmentFile(sourcePath)
    if (!file) {
      result.failed.push({ sourcePath, reason: 'Attach the file again.' })
      continue
    }
    if (file.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
      result.failed.push({
        sourcePath,
        reason: `'${file.name}' is over the ${MAX_MEGABYTES} MB chat attachment limit`
      })
      continue
    }
    try {
      const stored = await uploadBrowserAgentSessionAttachment(
        (method, params) => callPinned(target, method, params),
        target.sessionId,
        file.name,
        file
      )
      result.uploaded.push({ sourcePath, path: stored.path })
    } catch (error) {
      result.failed.push({
        sourcePath,
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return result
}
