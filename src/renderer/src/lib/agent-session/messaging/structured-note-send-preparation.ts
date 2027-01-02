import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { StructuredAgentSessionAttachment } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import {
  getPartialNoteImageRetry,
  recordPartialNoteImageDelivery,
  type PartialNoteImageRetryKey
} from './partial-note-image-retry'
import {
  needsCrossHostNoteImageUpload,
  normalizeStructuredNoteImagePaths,
  prepareSameHostNoteImages,
  prepareStructuredNoteImages,
  type StructuredNoteImageUploadDeps
} from './structured-note-image-upload'
import type { StructuredAgentSessionAttachmentPreparation } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'
import { UPLOAD_STALL_TIMEOUT_MS } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-upload-queue'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveNativeChatRuntimeSessionAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'

export type StructuredSendPreparation =
  | {
      ok: true
      initialText: string
      attachments: StructuredAgentSessionAttachment[]
      prepareAttachments?: StructuredAgentSessionAttachmentPreparation
      prepareForRelaunch?: (
        sessionId: string,
        target: RuntimeClientTarget,
        controls?: { signal?: AbortSignal }
      ) => Promise<{ text: string; attachments: StructuredAgentSessionAttachment[] }>
      imagesIncomplete: () => boolean
      unsupportedHost: () => boolean
      earlyRefusal: () => ActiveAgentNotesSendResult | null
      recordDelivered: () => void
    }
  | { ok: false; result: ActiveAgentNotesSendResult }

export function createStructuredSendPreparation(
  input: {
    worktreeId: string
    prompt: string
    /** `prompt` without generated workspace context; identifies the batch on a retry. */
    noteContent: string | undefined
    imagePaths: readonly string[] | undefined
    sourceHostId: ExecutionHostId
    sessionId: string
    runtime: RuntimeClientTarget
  },
  deps: StructuredNoteImageUploadDeps
): StructuredSendPreparation {
  const requestedUniquePaths = normalizeStructuredNoteImagePaths(input.imagePaths)
  const targetHostId = executionHostIdForStructuredTarget(input.runtime)
  const retryKey: PartialNoteImageRetryKey = {
    targetHostId,
    sessionId: input.sessionId,
    worktreeId: input.worktreeId,
    noteContent: (input.noteContent ?? input.prompt).trim(),
    imagePaths: requestedUniquePaths
  }
  if (!needsCrossHostNoteImageUpload(input)) {
    const sameHost = input.sourceHostId === targetHostId
    if (!sameHost || requestedUniquePaths.length === 0) {
      return {
        ok: true,
        initialText: input.prompt,
        attachments: [],
        imagesIncomplete: () => false,
        unsupportedHost: () => false,
        earlyRefusal: () => null,
        recordDelivered: () => {}
      }
    }
    const existingRetry = getPartialNoteImageRetry(retryKey)
    const pathsToSend = existingRetry ? existingRetry.missingImagePaths : requestedUniquePaths
    const prepared = prepareSameHostNoteImages(
      input.prompt,
      pathsToSend,
      existingRetry?.noteReference
    )
    const incomplete = Boolean(prepared.imagesIncomplete)
    const uploadedSourcePaths = prepared.uploadedSourcePaths ?? []
    const missingSourcePaths = prepared.missingSourcePaths ?? []
    return {
      ok: true,
      initialText: prepared.prompt,
      attachments: prepared.attachments,
      imagesIncomplete: () => incomplete,
      unsupportedHost: () => false,
      earlyRefusal: () => null,
      recordDelivered: () =>
        recordPartialNoteImageDelivery(retryKey, {
          sentPrompt: input.prompt,
          uploadedSourcePaths,
          missingSourcePaths
        })
    }
  }
  const resolveOwner = deps.resolveOwner ?? resolveNativeChatRuntimeSessionAttachmentOwner
  if (input.runtime.kind === 'environment') {
    const owner = resolveOwner({
      sessionId: input.sessionId,
      runtimeEnvironmentId: input.runtime.environmentId
    })
    if (owner.kind !== 'runtime-session') {
      return { ok: false, result: { status: 'not-ready', code: 'session-send-refused' } }
    }
  }

  const existingRetry = getPartialNoteImageRetry(retryKey)
  const pathsToUpload = existingRetry ? existingRetry.missingImagePaths : requestedUniquePaths
  const initialText = existingRetry
    ? existingRetry.noteReference
      ? `Follow-up screenshots for the previously sent notes (${existingRetry.noteReference})`
      : 'Follow-up screenshots for the previously sent notes'
    : input.prompt

  let incomplete = false
  let unsupported = false
  let uploadedSourcePaths: readonly string[] = []
  let missingSourcePaths: readonly string[] = pathsToUpload
  let refusal: ActiveAgentNotesSendResult | null = null

  const runPrepare = async (
    sessionId: string,
    runtime: RuntimeClientTarget,
    controls?: { signal?: AbortSignal; onProgress?: () => void; stallTimeoutMs?: number }
  ): Promise<{ text: string; attachments: StructuredAgentSessionAttachment[] }> => {
    const prepared = await prepareStructuredNoteImages(
      {
        prompt: input.prompt,
        imagePaths: pathsToUpload,
        sourceHostId: input.sourceHostId,
        sessionId,
        runtime,
        ...(existingRetry ? { retryNoteReference: existingRetry.noteReference } : {})
      },
      deps,
      controls
    )
    if (!prepared.ok) {
      refusal = prepared.result
      throw new Error('Attachment upload owner unavailable')
    }
    incomplete = Boolean(prepared.imagesIncomplete)
    unsupported = Boolean(prepared.unsupportedHost)
    uploadedSourcePaths = prepared.uploadedSourcePaths ?? []
    missingSourcePaths = prepared.missingSourcePaths ?? []
    if (prepared.retrySkippedSend) {
      refusal = {
        status: 'sent-without-all-images',
        ...(unsupported ? { code: 'host-image-upload-unsupported' } : {})
      }
      throw new Error('No missing screenshots uploaded on retry')
    }
    return { text: prepared.prompt, attachments: prepared.attachments }
  }

  return {
    ok: true,
    initialText,
    attachments: [],
    prepareAttachments: (_input, _isCurrent, controls) =>
      runPrepare(input.sessionId, input.runtime, {
        signal: controls?.signal,
        onProgress: controls?.onProgress,
        ...(deps.stallTimeoutMs !== undefined ? { stallTimeoutMs: deps.stallTimeoutMs } : {})
      }),
    prepareForRelaunch: (sessionId, runtime, controls) =>
      runPrepare(sessionId, runtime, {
        signal: controls?.signal,
        stallTimeoutMs: deps.stallTimeoutMs ?? UPLOAD_STALL_TIMEOUT_MS
      }),
    imagesIncomplete: () => incomplete,
    unsupportedHost: () => unsupported,
    earlyRefusal: () => refusal,
    recordDelivered: () =>
      recordPartialNoteImageDelivery(retryKey, {
        sentPrompt: input.prompt,
        uploadedSourcePaths,
        missingSourcePaths
      })
  }
}

export function settledStructuredSendResult(
  outcome: 'recorded' | 'unconfirmed' | 'other',
  prep: Extract<StructuredSendPreparation, { ok: true }>
): ActiveAgentNotesSendResult {
  if (outcome === 'recorded') {
    prep.recordDelivered()
    return prep.imagesIncomplete()
      ? {
          status: 'sent-without-all-images',
          ...(prep.unsupportedHost() ? { code: 'host-image-upload-unsupported' } : {})
        }
      : { status: 'sent' }
  }
  if (outcome === 'unconfirmed') {
    return { status: 'unconfirmed', code: 'runtime-unverifiable' }
  }
  return prep.earlyRefusal() ?? { status: 'not-writable', code: 'session-send-refused' }
}
