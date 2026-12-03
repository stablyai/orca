import type { CodexAppServerServerRequest } from '../../app-server/codex-app-server-connection-types'
import { disposeCodexServerRequest } from '../prompts/codex-server-request-disposition'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import * as codexRewind from '../threads/codex-structured-rewind'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps,
  CodexStructuredSessionEvent
} from './codex-structured-session-state'
import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { startCodexTerminalStopProbe } from '../background-work/codex-background-terminals'
import * as turnEnd from '../turns/codex-structured-turn-end-settlement'
import { settleCodexRequestEndWaiters } from '../turns/codex-request-end-wait'
import type { CodexComposerPredictions } from '../turns/codex-composer-predictions'

export type EmitCodexEvent = (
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
  const turnId =
    session.retryBudget &&
    (method === 'error' || method === 'turn/started' || method === 'turn/completed') &&
    (readCodexThreadId(params) ?? session.threadId) === session.threadId
      ? readCodexTurnId(params)
      : null
  const stalled = turnId !== null && session.retryBudget?.failed(turnId) === true
  if (stalled && method !== 'turn/completed') {
    return { accepted: true }
  }
  codexRewind.observeCodexRewindActivity(session, method, params)
  session.turnOpenWaits.observe(session.threadId, method, params)
  const afterStall = stalled && method === 'turn/completed'
  const admission = deliverCodexNotification(
    sessionId,
    session,
    method,
    params,
    input.emit,
    observedAt,
    dispatchSequenceAtReceipt,
    afterStall
  )
  if (admission.accepted && afterStall) {
    session.retryBudget?.interruptEnded(turnId)
  }
  return admission
}

export function deliverCodexNotification(
  sessionId: string,
  session: CodexSession | undefined,
  method: string,
  params: unknown,
  emit: EmitCodexEvent,
  observedAt?: number,
  dispatchSequenceAtReceipt?: number,
  afterStall?: boolean
): CodexJournalTranslationAdmission {
  if (!session) {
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
    ...(afterStall ? { stalledEndAlreadyPublished: true } : {}),
    ...(observedAt !== undefined ? { observedAt } : {}),
    ...(dispatchSequenceAtReceipt !== undefined ? { dispatchSequenceAtReceipt } : {})
  })
}

/** Journal first so observers never see an event ahead of its durable row. */
export function emitCodexSessionEvent(
  session: CodexSession,
  event: CodexStructuredSessionEvent,
  sessions: Map<string, CodexSession>,
  deps: CodexStructuredSessionAdapterDeps,
  predictions: CodexComposerPredictions
): CodexJournalTranslationAdmission {
  if (event.type === 'notification') {
    turnEnd.noteCodexTurnOpened(session, event.method, event.params)
    if (event.method === 'skills/changed') {
      session.skillReport?.refresh(true)
    }
  }
  const admission = session.translator?.handle(event) ?? { accepted: true }
  if (!admission.accepted) {
    return admission
  }
  if (event.type === 'notification') {
    turnEnd.publishCodexTurnOpened(session, event, sessions)
    if (!event.stalledEndAlreadyPublished) {
      turnEnd.settleCodexSendsInEndedTurn(session, event)
    }
    // Child records observe refused frames only after a retry reaches the journal.
    session.backgroundTasks.observe(event, session.prompts.takeAbandonedCommands())
    session.backgroundTasks.publishChildWork()
    startCodexTerminalStopProbe(sessions, event.sessionId, session, deps)
    if (!event.stalledEndAlreadyPublished) {
      predictions.observe(session, event)
    }
  }
  settleCodexRequestEndWaiters(session)
  deps.onEvent?.(event)
  return admission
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
  const disposition = disposeCodexServerRequest(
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
    session.connection.respondWithError(
      request.id,
      -32001,
      `Orca could not durably record ${request.method} prompt (${admission.reason})`
    )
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
