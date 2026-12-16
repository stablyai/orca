import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import type { ClaudeUnansweredSend } from '../../subagents/claude-subagent-journaled-identities'
import { claudeDispatchRejection } from './claude-structured-dispatch-content'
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

export const MAX_RETIRED_DISPATCH_WAITERS = 64

// Never equals claudeDispatchContentKey (which starts with `v1:`), so seeded waiters match by UUID only.
const UNMATCHABLE_REPLAY_CONTENT_KEY = ''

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

/** Rebuild lost retired waiters from journaled handed-over sends so post-restart echoes still settle. */
export function seedRetiredClaudeDispatchWaiters(
  session: ClaudeSession,
  sessionId: string,
  unansweredSends: readonly ClaudeUnansweredSend[] | undefined,
  truncated?: boolean
): void {
  if (truncated) {
    session.replayContentFallbackBlocked = true
  }
  if (!unansweredSends?.length) {
    return
  }
  const existing = new Set(session.retiredDispatchWaiters.map((waiter) => waiter.sentUuid))
  for (const send of unansweredSends) {
    const sentUuid = claudePromptUuidForSubmission(
      sessionId,
      agentJournalSubmissionKey(send.clientMessageId)
    )
    if (existing.has(sentUuid)) {
      continue
    }
    existing.add(sentUuid)
    retireWaiter(session, {
      resolve: () => {},
      acceptsResult: false,
      clientMessageId: send.clientMessageId,
      sentUuid,
      dispatchSequence: 0,
      requestedAt: send.requestedAt,
      priorTurnId: null,
      // Restarted sends may already have started before exit; never reject them as unrun on lifecycle frames.
      commandLifecycle: 'started',
      replayContentKey: UNMATCHABLE_REPLAY_CONTENT_KEY
    })
  }
}

export function settleCancelledClaudeDispatchWaiters(
  session: ClaudeSession,
  cancelledUuids: readonly string[],
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  rejectClaudeDispatchWaiters(
    session,
    cancelledUuids,
    agentSessionFailureFact('cancelled'),
    onSettledLate
  )
}

export function rejectClaudeDispatchWaiters(
  session: ClaudeSession,
  uuids: readonly string[],
  fact: SubmissionRejectionFact,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  const named = new Set(uuids)
  const activeWaiters = session.dispatchWaiters.filter((waiter) => named.has(waiter.sentUuid))
  const retiredWaiters = session.retiredDispatchWaiters.filter((waiter) =>
    named.has(waiter.sentUuid)
  )
  // Release and report each waiter together to preserve host ownership.
  const report = (waiter: ClaudeDispatchWaiter): void => {
    if (waiter.clientMessageId) {
      onSettledLate?.({
        clientMessageId: waiter.clientMessageId,
        state: 'rejected',
        unrun: true,
        ...claudeDispatchRejection(fact)
      })
    }
  }
  for (const waiter of activeWaiters) {
    if (waiter.echoUuid) {
      settleClaudeDispatchWaiter(session, waiter, waiter.echoUuid, onSettledLate)
    } else {
      forgetWaiter(session, waiter)
      waiter.resolve(null)
      report(waiter)
    }
  }
  for (const waiter of retiredWaiters) {
    forgetRetiredWaiter(session, waiter)
    report(waiter)
  }
}

/** Retain uncertain sends for late replay; never resend messages that may already have run. */
export function releaseClaudeDispatchWaitersInDoubt(
  session: ClaudeSession,
  waiters: readonly ClaudeDispatchWaiter[],
  reason: string,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  for (const waiter of waiters) {
    retireWaiter(session, waiter)
    waiter.resolve(null)
    waiter.doubtReported = true
    if (waiter.clientMessageId) {
      onSettledLate?.({ clientMessageId: waiter.clientMessageId, state: 'unknown', reason })
    }
  }
}

/** Retain bounded waiter identities after exit so late replay can still settle delivery. */
export function retireClaudeDispatchWaiters(session: ClaudeSession): void {
  flushClaudeDispatchEchoes(session, session.reportDeferredDispatch)
  for (const waiter of session.dispatchWaiters.splice(0)) {
    retireWaiter(session, waiter)
    waiter.resolve(null)
  }
}
