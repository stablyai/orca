import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  type AgentSessionAttachmentPathUploadResult,
  type AgentSessionAttachmentUploadProgressEvent
} from '../../../../../shared/agent-session/agent-session-attachments'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { StructuredAgentSessionAttachment } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  formatUnsupportedHostImageUploadPrompt,
  resolveCrossHostNoteImageUpload
} from './cross-workspace-notes-context'
import { formatMissingScreenshotsRetryPrompt } from './partial-note-image-retry'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { resolveNativeChatRuntimeSessionAttachmentOwner } from '@/components/native-chat/attachments/uploads/native-chat-attachment-owner'
import {
  abortNativeChatSessionAttachmentUpload,
  prepareNativeChatSessionAttachmentUpload,
  uploadNativeChatSessionAttachmentPaths
} from '@/components/native-chat/attachments/uploads/native-chat-session-attachment-upload'

export type StructuredNoteImageUploadDeps = {
  resolveOwner?: typeof resolveNativeChatRuntimeSessionAttachmentOwner
  prepareUpload?: typeof prepareNativeChatSessionAttachmentUpload
  uploadPaths?: typeof uploadNativeChatSessionAttachmentPaths
  abortUpload?: typeof abortNativeChatSessionAttachmentUpload
  onUploadProgress?: (
    listener: (event: AgentSessionAttachmentUploadProgressEvent) => void
  ) => () => void
  stallTimeoutMs?: number
}

export type StructuredNoteImageUploadControls = {
  signal?: AbortSignal
  onProgress?: () => void
  stallTimeoutMs?: number
}

export type PreparedStructuredNoteImages =
  | {
      ok: true
      prompt: string
      attachments: StructuredAgentSessionAttachment[]
      /** True when one or more screenshots failed, were skipped, or could not be uploaded to an older host. */
      imagesIncomplete?: boolean
      /** True when the paired host does not advertise chat attachment upload capability. */
      unsupportedHost?: boolean
      /** Source paths that succeeded during this upload attempt. */
      uploadedSourcePaths?: string[]
      /** Source paths that still have not been uploaded after this attempt. */
      missingSourcePaths?: string[]
      /** True on a screenshot-only retry when zero new images uploaded so no duplicate message should be sent. */
      retrySkippedSend?: boolean
    }
  | { ok: false; result: ActiveAgentNotesSendResult }

function uploadErrorReason(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }
  return 'upload failed'
}

export function normalizeStructuredNoteImagePaths(
  imagePaths: readonly string[] | undefined
): string[] {
  return [...new Set((imagePaths ?? []).map((p) => p.trim()).filter(Boolean))].slice(
    0,
    AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
  )
}

export function needsCrossHostNoteImageUpload(input: {
  imagePaths: readonly string[] | undefined
  sourceHostId: ExecutionHostId
  runtime: RuntimeClientTarget
}): boolean {
  return (
    normalizeStructuredNoteImagePaths(input.imagePaths).length > 0 &&
    input.sourceHostId === LOCAL_EXECUTION_HOST_ID &&
    input.runtime.kind === 'environment'
  )
}

function defaultProgressSubscription():
  | ((listener: (event: AgentSessionAttachmentUploadProgressEvent) => void) => () => void)
  | undefined {
  return typeof window !== 'undefined' &&
    typeof window.api?.fs?.onAgentSessionAttachmentUploadProgress === 'function'
    ? (listener) => window.api.fs.onAgentSessionAttachmentUploadProgress(listener)
    : undefined
}

export async function prepareStructuredNoteImages(
  input: {
    prompt: string
    imagePaths: readonly string[] | undefined
    sourceHostId: ExecutionHostId
    sessionId: string
    runtime: RuntimeClientTarget
    /** Present on retry after the note text was already sent: sends only newly uploaded screenshots. */
    retryNoteReference?: string
  },
  deps: StructuredNoteImageUploadDeps = {},
  controls: StructuredNoteImageUploadControls = {}
): Promise<PreparedStructuredNoteImages> {
  const uniquePaths = normalizeStructuredNoteImagePaths(input.imagePaths)
  if (uniquePaths.length === 0) {
    return { ok: true, prompt: input.prompt, attachments: [] }
  }
  const targetHostId = executionHostIdForStructuredTarget(input.runtime)
  if (input.sourceHostId === targetHostId) {
    return {
      ok: true,
      prompt: input.prompt,
      attachments: uniquePaths.map((path) => ({ path, previewUri: '' }))
    }
  }
  if (input.sourceHostId === LOCAL_EXECUTION_HOST_ID && input.runtime.kind === 'environment') {
    const resolveOwner = deps.resolveOwner ?? resolveNativeChatRuntimeSessionAttachmentOwner
    const prepareUpload = deps.prepareUpload ?? prepareNativeChatSessionAttachmentUpload
    const uploadPaths = deps.uploadPaths ?? uploadNativeChatSessionAttachmentPaths
    const abortUpload = deps.abortUpload ?? abortNativeChatSessionAttachmentUpload
    const subscribeProgress = deps.onUploadProgress ?? defaultProgressSubscription()
    const retryNoteReference = input.retryNoteReference
    const isRetry = retryNoteReference !== undefined
    const owner = resolveOwner({
      sessionId: input.sessionId,
      runtimeEnvironmentId: input.runtime.environmentId
    })
    if (owner.kind !== 'runtime-session') {
      return { ok: false, result: { status: 'not-ready', code: 'session-send-refused' } }
    }
    const signal = controls.signal
    if (signal?.aborted) {
      throw new Error('Attachment upload aborted')
    }
    const requestId = createNonSecureContextUuid()
    const stallTimeoutMs = controls.stallTimeoutMs ?? deps.stallTimeoutMs
    let aborted = false
    let uploadStarted = false
    let abortNotified = false
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let rejectAbort: ((error: Error) => void) | null = null
    const abortPromise = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    // Prevent unhandled rejection if abort fires after the main promise already settled.
    void abortPromise.catch(() => {})

    const triggerAbort = (reason: string): void => {
      if (aborted) {
        return
      }
      aborted = true
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
      if (uploadStarted && !abortNotified) {
        abortNotified = true
        abortUpload(requestId)
      }
      rejectAbort?.(new Error(reason))
    }

    const resetStallTimer = (): void => {
      if (stallTimeoutMs === undefined || aborted) {
        return
      }
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
      }
      stallTimer = setTimeout(() => triggerAbort('Attachment upload stalled'), stallTimeoutMs)
    }

    const onSignalAbort = (): void => triggerAbort('Attachment upload aborted')
    signal?.addEventListener('abort', onSignalAbort, { once: true })
    const unsubscribeProgress = subscribeProgress?.((event) => {
      if (event.requestId === requestId) {
        controls.onProgress?.()
        resetStallTimer()
      }
    })
    resetStallTimer()

    let uploadResult: AgentSessionAttachmentPathUploadResult
    try {
      const prepared = await Promise.race([prepareUpload(owner), abortPromise])
      if (aborted || signal?.aborted) {
        throw new Error('Attachment upload aborted')
      }
      if (!prepared.ok) {
        return {
          ok: true,
          prompt: isRetry ? '' : formatUnsupportedHostImageUploadPrompt(input.prompt),
          attachments: [],
          imagesIncomplete: true,
          unsupportedHost: true,
          uploadedSourcePaths: [],
          missingSourcePaths: uniquePaths,
          ...(isRetry ? { retrySkippedSend: true } : {})
        }
      }
      uploadStarted = true
      uploadResult = await Promise.race([
        uploadPaths(uniquePaths, prepared.target, requestId),
        abortPromise
      ])
    } catch (error) {
      if (aborted || signal?.aborted) {
        if (uploadStarted && !abortNotified) {
          abortNotified = true
          abortUpload(requestId)
        }
        throw error
      }
      const reason = uploadErrorReason(error)
      uploadResult = {
        uploaded: [],
        skipped: [],
        failed: uniquePaths.map((sourcePath) => ({ sourcePath, reason }))
      }
    } finally {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
      signal?.removeEventListener('abort', onSignalAbort)
      unsubscribeProgress?.()
    }
    const uploadedSourcePaths = uploadResult.uploaded.map((entry) => entry.sourcePath)
    const uploadedSet = new Set(uploadedSourcePaths)
    const missingSourcePaths = uniquePaths.filter((path) => !uploadedSet.has(path))
    const imagesIncomplete =
      missingSourcePaths.length > 0 ||
      uploadResult.failed.length > 0 ||
      uploadResult.skipped.length > 0

    if (retryNoteReference !== undefined) {
      if (uploadResult.uploaded.length === 0) {
        return {
          ok: true,
          prompt: '',
          attachments: [],
          imagesIncomplete: true,
          uploadedSourcePaths,
          missingSourcePaths,
          retrySkippedSend: true
        }
      }
      const resolved = formatMissingScreenshotsRetryPrompt(retryNoteReference, uploadResult)
      return {
        ok: true,
        prompt: resolved.prompt,
        attachments: resolved.attachmentPaths.map((path) => ({ path, previewUri: '' })),
        ...(imagesIncomplete ? { imagesIncomplete: true } : {}),
        uploadedSourcePaths,
        missingSourcePaths
      }
    }

    const resolved = resolveCrossHostNoteImageUpload(input.prompt, uploadResult)
    return {
      ok: true,
      prompt: resolved.prompt,
      attachments: resolved.attachmentPaths.map((path) => ({ path, previewUri: '' })),
      ...(imagesIncomplete ? { imagesIncomplete: true } : {}),
      uploadedSourcePaths,
      missingSourcePaths
    }
  }
  // Remote/SSH source images live on another host that this client cannot upload from; keep paths in text only.
  return { ok: true, prompt: input.prompt, attachments: [] }
}
