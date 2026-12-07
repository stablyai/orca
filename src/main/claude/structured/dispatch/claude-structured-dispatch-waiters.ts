import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeLateDispatchSettlement } from '../turns/claude-replay-turn-resolution'

export function settleClaudeDispatchWaiter(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  report?: ClaudeLateDispatchSettlement,
  answeredInTurn?: AgentJournalAnsweredTurnIdentity
): void {
  forgetWaiter(session, waiter)
  const receiptUuid = waiter.echoUuid ?? uuid
  waiter.settledUuid = receiptUuid
  waiter.resolve(receiptUuid)
  if (waiter.clientMessageId) {
    report?.({
      clientMessageId: waiter.clientMessageId,
      providerIdentity: {
        provider: 'claude',
        sessionId: session.providerSessionId,
        uuid: receiptUuid
      },
      ...(answeredInTurn ? { answeredInTurn } : {})
    })
  }
}

export function flushClaudeDispatchEchoes(
  session: ClaudeSession,
  report?: ClaudeLateDispatchSettlement,
  attribution?: (waiter: ClaudeDispatchWaiter) => AgentJournalAnsweredTurnIdentity | undefined
): void {
  for (const waiter of session.dispatchWaiters.slice()) {
    if (waiter.echoUuid) {
      settleClaudeDispatchWaiter(session, waiter, waiter.echoUuid, report, attribution?.(waiter))
    }
  }
}

const MAX_RETIRED_DISPATCH_WAITERS = 64

export function forgetRetiredWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.retiredDispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.retiredDispatchWaiters.splice(index, 1)
  }
}

/** Queued sends may wait a whole turn; only provider or process evidence settles delivery, never time. */
export function waitForReplay(
  session: ClaudeSession,
  acceptsResult: boolean,
  sentUuid: string,
  replayContentKey: string,
  clientMessageId: string | null,
  requestedAt: number | null
): { waiter: ClaudeDispatchWaiter; promise: Promise<string | null> } {
  let waiter!: ClaudeDispatchWaiter
  const promise = new Promise<string | null>((resolve) => {
    waiter = {
      acceptsResult,
      clientMessageId,
      sentUuid,
      dispatchSequence: session.dispatchSequence,
      requestedAt,
      priorTurnId: session.translator?.currentTurnId ?? null,
      replayContentKey,
      resolve
    }
    session.dispatchWaiters.push(waiter)
  })
  return { waiter, promise }
}

export function forgetWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.dispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.dispatchWaiters.splice(index, 1)
  }
}

export function retireWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  forgetWaiter(session, waiter)
  if (!waiter.retired) {
    waiter.retired = true
    session.retiredDispatchWaiters.push(waiter)
    if (session.retiredDispatchWaiters.length > MAX_RETIRED_DISPATCH_WAITERS) {
      session.replayContentFallbackBlocked = true
      session.retiredDispatchWaiters.splice(
        0,
        session.retiredDispatchWaiters.length - MAX_RETIRED_DISPATCH_WAITERS
      )
    }
  }
}
