import type { CodexAppServerServerRequest } from '../../app-server/codex-app-server-connection-types'
import { disposeCodexServerRequest } from '../prompts/codex-server-request-disposition'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import * as codexRewind from '../threads/codex-structured-rewind'
import type { CodexSession, CodexStructuredSessionEvent } from './codex-structured-session-state'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'

type EmitCodexEvent = (
  session: CodexSession,
  event: CodexStructuredSessionEvent
) => CodexJournalTranslationAdmission

export function translateCodexNotification(input: {
  sessionId: string
  session: CodexSession
  method: string
  params: unknown
  observedAt?: number
  dispatchSequenceAtReceipt?: number
  emit: EmitCodexEvent
}): CodexJournalTranslationAdmission {
  const { sessionId, session, method, params, observedAt, dispatchSequenceAtReceipt } = input
  codexRewind.observeCodexRewindActivity(session, method, params)
  session.turnOpenWaits.observe(session.threadId, method, params)
  return deliverCodexNotification(
    sessionId,
    session,
    method,
    params,
    input.emit,
    observedAt,
    dispatchSequenceAtReceipt
  )
}

export function deliverCodexNotification(
  sessionId: string,
  session: CodexSession | undefined,
  method: string,
  params: unknown,
  emit: EmitCodexEvent,
  observedAt?: number,
  dispatchSequenceAtReceipt?: number
): CodexJournalTranslationAdmission {
  if (!session) {
    return { accepted: true }
  }
  if (session.connection.external && method === 'serverRequest/resolved') {
    const threadId = readCodexThreadId(params)
    const { requestId } = readRecord(params)
    if (threadId && (typeof requestId === 'number' || typeof requestId === 'string')) {
      for (const [itemId, prompt] of session.prompts.boundPrompts) {
        if (prompt.threadId === threadId && prompt.requestId === requestId) {
          session.translator?.resolvePrompt(itemId)
          session.prompts.forget(prompt)
        }
      }
    }
    return { accepted: true }
  }
  const threadId = readCodexThreadId(params) ?? session.threadId
  // Settle echoes in the translator, where replay-stable ordinals are assigned.
  return emit(session, {
    type: 'notification',
    sessionId,
    threadId,
    method,
    params,
    ...(observedAt !== undefined ? { observedAt } : {}),
    ...(dispatchSequenceAtReceipt !== undefined ? { dispatchSequenceAtReceipt } : {})
  })
}

export function deliverCodexServerRequest(
  sessionId: string,
  session: CodexSession | undefined,
  request: CodexAppServerServerRequest,
  emit: EmitCodexEvent
): CodexJournalTranslationAdmission {
  if (!session) {
    return { accepted: true }
  }
  const external = session.connection.external === true
  const disposition = external
    ? { kind: 'prompt' as const, prompt: session.prompts.register(request) }
    : disposeCodexServerRequest(
        session.prompts,
        session.connection,
        request,
        session.readOnly ?? null
      )
  const threadId = readCodexThreadId(request.params) ?? session.threadId
  if (disposition.kind === 'responded') {
    const admission = emit(session, {
      type: 'server-request',
      sessionId,
      threadId,
      method: request.method,
      params: request.params
    })
    if (!admission.accepted) {
      void session.forceCloseUnexpected?.(
        new Error(
          `Codex server request ${request.method} could not be durably recorded (${admission.reason})`
        )
      )
    }
    return admission
  }
  const prompt = disposition.prompt
  if (!prompt) {
    return { accepted: true }
  }
  const admission = emit(session, {
    type: 'prompt',
    sessionId,
    threadId: prompt.threadId,
    method: request.method,
    params: request.params,
    codexItemId: prompt.codexItemId,
    promptKey: prompt.promptKey
  })
  if (!admission.accepted) {
    session.prompts.forget(prompt)
    if (!external) {
      session.connection.respondWithError(
        request.id,
        -32001,
        `Orca could not durably record ${request.method} prompt (${admission.reason})`
      )
    }
  }
  return admission
}

export function deliverCodexUnhandledFrame(
  sessionId: string,
  session: CodexSession | undefined,
  kind: string,
  payload: unknown,
  emit: EmitCodexEvent
): CodexJournalTranslationAdmission {
  if (!session) {
    return { accepted: true }
  }
  const admission = emit(session, {
    type: 'provider-frame',
    sessionId,
    threadId: readCodexThreadId(payload) ?? session.threadId,
    kind,
    payload
  })
  if (!admission.accepted) {
    // Unhandled frames have no replay cursor; recover the provider rather than drop diagnostics.
    void session.forceCloseUnexpected?.(
      new Error(`Codex provider frame ${kind} could not be durably recorded (${admission.reason})`)
    )
  }
  return admission
}
