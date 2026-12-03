import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { CodexProviderRetryBudget } from '../turns/codex-provider-retry-budget'
import { interruptCodexTurn } from '../turns/codex-structured-turn-cancellation'
import { settleCodexRequestEndWaiters } from '../turns/codex-request-end-wait'
import { settleCodexSendsInEndedTurn } from '../turns/codex-structured-turn-end-settlement'
import type { CodexStructuredNotificationRetry } from './codex-structured-notification-retry'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'
import { translateCodexNotification, type EmitCodexEvent } from './codex-structured-provider-events'

export const CODEX_STALLED_RETRY = 'orca/stalled-retry'
const STALLED_RETRY_INTERRUPT_TIMEOUT_MS = 10_000

export function createCodexRetryBudgetTranslator(
  sessions: Map<string, CodexSession>,
  deps: CodexStructuredSessionAdapterDeps,
  notifications: () => CodexStructuredNotificationRetry,
  emit: EmitCodexEvent
) {
  const now = deps.now ?? Date.now
  return (
    sessionId: string,
    session: CodexSession,
    method: string,
    params: unknown,
    observedAt?: number,
    dispatchSequenceAtReceipt?: number,
    liveGeneration?: string
  ): CodexJournalTranslationAdmission => {
    if (method === CODEX_STALLED_RETRY) {
      return settleStalledCodexRetry(session, sessionId, params, now, deps.logger)
    }
    if (
      liveGeneration === session.acquisitionGeneration &&
      (session.retryBudget || method === 'error')
    ) {
      observeCodexRetryBudget({
        session,
        sessionId,
        method,
        params,
        observedAt,
        liveGeneration,
        now,
        isCurrent: () => sessions.get(sessionId) === session && !session.ended,
        retryNotifications: notifications()
      })
    }
    return translateCodexNotification({
      sessionId,
      session,
      method,
      params,
      observedAt,
      dispatchSequenceAtReceipt,
      emit
    })
  }
}

function observeCodexRetryBudget(input: {
  session: CodexSession
  sessionId: string
  method: string
  params: unknown
  observedAt?: number | undefined
  liveGeneration: string
  now: () => number
  isCurrent: () => boolean
  retryNotifications: CodexStructuredNotificationRetry
}): void {
  const { session, sessionId, method, params, liveGeneration, now } = input
  if (
    session.connection.closed ||
    session.orcaClose ||
    (readCodexThreadId(params) ?? session.threadId) !== session.threadId
  ) {
    return
  }
  const turnId = readCodexTurnId(params)
  if (!turnId) {
    return
  }
  const budget = (session.retryBudget ??= new CodexProviderRetryBudget())
  budget.observe({
    turnId,
    method,
    params,
    liveGeneration,
    observedAt: input.observedAt,
    active: session.activeTurnIds?.has(turnId) === true && !session.abortedTurnIds?.has(turnId),
    now,
    expire: (id, token) => {
      const expire = (): void => {
        if (input.isCurrent() && !session.connection.closed && !session.orcaClose) {
          input.retryNotifications.handle(sessionId, CODEX_STALLED_RETRY, { turnId: id, token })
        }
      }
      const written = session.events?.written?.()
      const buffered =
        session.connection instanceof CodexSharedServerLease
          ? session.connection.queue.afterBuffered()
          : undefined
      if (written || buffered) {
        // The shared reader yields between chunks even after journal pressure lifts.
        void Promise.all([written, buffered]).then(
          ([result]) => (!result || result.ok) && expire(),
          () => {}
        )
      } else {
        expire()
      }
    }
  })
}

function settleStalledCodexRetry(
  session: CodexSession,
  sessionId: string,
  params: unknown,
  now: () => number,
  logger?: StructuredAgentSessionLogger
): CodexJournalTranslationAdmission {
  const budget = session.retryBudget
  const turnId = readCodexTurnId(params)
  const error =
    turnId && budget?.failure(turnId, readRecord(params).token, session.acquisitionGeneration)
  if (
    !turnId ||
    !error ||
    !budget ||
    session.ended ||
    session.connection.closed ||
    session.orcaClose ||
    !session.activeTurnIds?.has(turnId) ||
    session.abortedTurnIds?.has(turnId)
  ) {
    return { accepted: true }
  }
  const end = {
    type: 'notification' as const,
    sessionId,
    threadId: session.threadId,
    method: 'turn/completed',
    params: { threadId: session.threadId, turn: { id: turnId, status: 'failed', error } },
    observedAt: now(),
    stalled: true as const
  }
  const admission = session.translator?.handle(end) ?? { accepted: true as const }
  if (admission.accepted) {
    budget.finalize(turnId)
    settleCodexSendsInEndedTurn(session, end)
    void interruptStalledCodexRetry(session, sessionId, turnId, logger)
  }
  return admission
}

async function interruptStalledCodexRetry(
  session: CodexSession,
  sessionId: string,
  turnId: string,
  logger?: StructuredAgentSessionLogger
): Promise<void> {
  try {
    const result = await interruptCodexTurn({
      session,
      threadId: session.threadId,
      turnId,
      requestTimeoutMs: STALLED_RETRY_INTERRUPT_TIMEOUT_MS,
      retireOnHang: false
    })
    if (!result.cancelled && !result.refusal?.turnNotRunning) {
      throw new Error(result.refusal?.detail?.text ?? 'Codex refused the turn interrupt')
    }
  } catch (error) {
    logger?.warn('interrupting a stalled Codex turn failed', {
      scope: 'codex-stalled-retry',
      sessionId,
      error
    })
  } finally {
    session.activeTurnIds?.delete(turnId)
    session.abortedTurnIds?.delete(turnId)
    session.retryBudget?.interruptEnded(turnId)
    settleCodexRequestEndWaiters(session)
  }
}
