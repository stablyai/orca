import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { RESTART_CONTINUATION_ROW_PREFIX } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { retryableStart } from './structured-agent-session-restart-retry-wave'
// Preserve dispatch outcomes; transport success alone cannot prove continuation.

import {
  readAgentSessionFailureFact,
  type UnreadAgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { DISPATCH_REJECTED_CANCELLED } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type {
  StructuredAgentSessionContinuationDeps,
  StructuredAgentSessionContinuationHost,
  StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'

export const RESTART_CONTINUATION_UNANSWERED = 'agent_session_restart_continuation_unanswered'

/** Personal messages meet these refusals too; advise retry instead. */
const OWNERSHIP_REFUSALS = new Set([
  'agent_session_conflict',
  'agent_session_ownership_unknown',
  'execution_owner_reconciling'
])

export type ContinuationSubmission = {
  clientMessageId?: string
  handedOverAt?: number
  handoverRecorded?: true
  dispatchState?: string
  reason?: string | null
  rejection?: UnreadAgentSessionFailureFact
}

export function refusedBy(
  sessionId: string,
  submission: ContinuationSubmission
): StructuredAgentSessionContinuationOutcome {
  // Failure guidance uses the typed start-refusal code.
  const refusal = readAgentSessionFailureFact(submission.rejection)?.refusal
  return {
    sessionId,
    ...(retryableStart(submission, refusal) ? { transientStart: true as const } : {}),
    outcome: 'refused',
    ...(submission.clientMessageId ? { rejectedMessageId: submission.clientMessageId } : {}),
    reason: refusal?.code ?? submission.reason ?? 'agent_session_dispatch_rejected',
    ...(refusal ? { refusal } : {})
  }
}

export function verdictOf(
  sessionId: string,
  submission: ContinuationSubmission | undefined
): StructuredAgentSessionContinuationOutcome {
  const dispatch = submission?.dispatchState
  if (submission && dispatch === 'rejected') {
    return refusedBy(sessionId, submission)
  }
  if (dispatch === 'pending') {
    return { sessionId, outcome: 'pending' }
  }
  // Missing/unknown peer state proves neither success nor failure; do not write a continuation note.
  return dispatch === 'accepted'
    ? { sessionId, outcome: 'continued' }
    : { sessionId, outcome: 'unknown' }
}

type SubmissionWait = (
  sessionId: string,
  clientMessageId: string,
  signal?: AbortSignal,
  budgetMs?: number
) => Promise<ContinuationSubmission | undefined>

const SETTLEMENT_RETRY_INITIAL_MS = 50
const SETTLEMENT_RETRY_MAX_MS = 500

type SignalAwaitResult<T> = { ok: true; value: T } | { ok: false }

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<SignalAwaitResult<T>> {
  if (!signal) {
    return promise.then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const })
    )
  }
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.resolve({ ok: false })
  }
  return new Promise<SignalAwaitResult<T>>((resolve) => {
    const onAbort = (): void => {
      resolve({ ok: false })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve({ ok: true, value })
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve({ ok: false })
      }
    )
  })
}

function waitDelayWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Re-wait with capped backoff when a bounded wait returns undefined early (e.g. full waiter pool). */
async function awaitWithinBudget(
  wait: SubmissionWait,
  sessionId: string,
  clientMessageId: string,
  signal: AbortSignal | undefined,
  deadlineAt: number | undefined,
  initialBudgetMs: number | undefined,
  keepOpenUntilDeadline: boolean
): Promise<ContinuationSubmission | undefined> {
  let retryDelayMs = SETTLEMENT_RETRY_INITIAL_MS
  let nextBudgetMs = initialBudgetMs
  let finalCheck = false
  while (!signal?.aborted) {
    let pending: Promise<ContinuationSubmission | undefined>
    try {
      pending = wait(sessionId, clientMessageId, signal, nextBudgetMs)
    } catch {
      return undefined
    }
    const attempt = await awaitWithSignal(pending, signal)
    if (
      !attempt.ok ||
      attempt.value !== undefined ||
      finalCheck ||
      !keepOpenUntilDeadline ||
      deadlineAt === undefined ||
      signal?.aborted
    ) {
      return attempt.ok ? attempt.value : undefined
    }
    const remainingMs = deadlineAt - performance.now()
    if (!(remainingMs > 0)) {
      return undefined
    }
    if (!(await waitDelayWithSignal(Math.min(remainingMs, retryDelayMs), signal))) {
      return undefined
    }
    retryDelayMs = Math.min(retryDelayMs * 2, SETTLEMENT_RETRY_MAX_MS)
    const afterSleepMs = deadlineAt - performance.now()
    if (!(afterSleepMs > 0)) {
      finalCheck = true
      nextBudgetMs = 0
    } else {
      nextBudgetMs = afterSleepMs
    }
  }
  return undefined
}

/** Initial acceptance is usually pending; settled provider state decides. */
export async function settledVerdict(
  deps: { awaitSettlement: SubmissionWait; awaitDispatched: SubmissionWait },
  sessionId: string,
  clientMessageId: string,
  fallback: ContinuationSubmission | undefined,
  signal?: AbortSignal,
  budgetMs?: number
): Promise<StructuredAgentSessionContinuationOutcome> {
  if (signal?.aborted) {
    return verdictOf(sessionId, fallback)
  }
  const deadlineAt =
    budgetMs !== undefined && Number.isFinite(budgetMs) ? performance.now() + budgetMs : undefined
  const settled = await awaitWithinBudget(
    deps.awaitSettlement,
    sessionId,
    clientMessageId,
    signal,
    deadlineAt,
    budgetMs,
    fallback?.dispatchState === undefined || fallback.dispatchState === 'pending'
  )
  const verdict = verdictOf(sessionId, settled ?? fallback)
  if (verdict.outcome !== 'unknown' || !settled || signal?.aborted) {
    return verdict
  }
  const remainingMs =
    deadlineAt === undefined ? undefined : Math.max(0, deadlineAt - performance.now())
  if (remainingMs === 0) {
    return verdict
  }
  // Handed over during a turn that ended without it (Claude's post-restart startup turn); the next turn may still take it.
  const dispatched = await awaitWithinBudget(
    deps.awaitDispatched,
    sessionId,
    clientMessageId,
    signal,
    deadlineAt,
    remainingMs,
    true
  )
  return dispatched ? verdictOf(sessionId, dispatched) : verdict
}

export function restartNoteWriter(
  host: Pick<StructuredAgentSessionContinuationHost, 'sessions' | 'conversationFence' | 'now'>,
  cause = ''
): StructuredAgentSessionContinuationDeps['note'] {
  return async (sessionId, text, tone, continuationId) => {
    const session = host.sessions.get(sessionId)
    const fence = host.conversationFence(sessionId)
    if (!session || fence === null) {
      return
    }
    await session.journal.appendItem(
      {
        provider: 'orca',
        clientMessageId: `${RESTART_CONTINUATION_ROW_PREFIX}${cause}${sessionId}:${host.now()}`
      },
      { kind: 'status', text, ...(tone ? { tone } : {}) },
      {
        fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ...(continuationId ? { atHandoverOf: continuationId } : {})
      }
    )
  }
}

export async function settleUnansweredSafely(
  deps: Pick<StructuredAgentSessionContinuationDeps, 'settleUnanswered' | 'logger'>,
  sessionId: string,
  clientMessageId: string
): Promise<ContinuationSubmission | undefined> {
  try {
    return await deps.settleUnanswered(sessionId, clientMessageId)
  } catch {
    deps.logger.warn('settling an unanswered restart continuation failed', {
      scope: 'restart-continuation-settle',
      sessionId
    })
    return undefined
  }
}

export async function noteContinuationOutcome(
  deps: StructuredAgentSessionContinuationDeps,
  sessionId: string,
  result: StructuredAgentSessionContinuationOutcome
): Promise<void> {
  try {
    await deps.liftRestartHold(sessionId)
  } catch {
    deps.logger.warn('releasing queued messages after a restart continuation failed', {
      scope: 'restart-continuation-queue',
      sessionId
    })
  }
  if (result.outcome === 'refused' && result.transientStart && deps.deferRefusedNote?.()) {
    return
  }
  if (deps.quietWhenStopped && result.reason === DISPATCH_REJECTED_CANCELLED) {
    return
  }
  if (result.rejectedMessageId && deps.startFailureSaved(sessionId, result.rejectedMessageId)) {
    return
  }
  if (result.outcome === 'continued') {
    // Attribute only accepted dispatch; note failure must not turn delivered work into failure.
    try {
      await deps.note(sessionId, AGENT_SESSION_RESTART_CONTINUATION_NOTE)
    } catch {
      reportNoteFailed(deps, sessionId)
    }
  } else {
    await noteContinuationNotContinued(
      deps,
      sessionId,
      result.outcome !== 'refused'
        ? 'unconfirmed'
        : OWNERSHIP_REFUSALS.has(result.reason ?? '')
          ? 'not-connected'
          : 'refused'
    )
  }
}

/** Persist failure in chat beyond transient toast/dialog state. */
async function noteContinuationNotContinued(
  deps: Pick<StructuredAgentSessionContinuationDeps, 'note' | 'logger'>,
  sessionId: string,
  outcome: 'refused' | 'not-connected' | 'unconfirmed'
): Promise<void> {
  try {
    await (outcome === 'unconfirmed'
      ? deps.note(sessionId, AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE, 'warning')
      : deps.note(
          sessionId,
          outcome === 'refused'
            ? AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE
            : AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE,
          'error'
        ))
  } catch {
    reportNoteFailed(deps, sessionId)
  }
}

/** Omit errors that may contain private recovery payloads. */
function reportNoteFailed(deps: { logger: StructuredAgentSessionLogger }, sessionId: string): void {
  deps.logger.warn('writing a restart continuation note failed', {
    scope: 'restart-continuation-note',
    sessionId
  })
}
