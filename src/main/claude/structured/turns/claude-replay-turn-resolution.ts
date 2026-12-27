import {
  claudeResultUserMessageUuids,
  type ClaudeTurnAnswers
} from '../journal/claude-internal-message-content'
import {
  observeClaudeCommandLifecycle,
  releaseClaudeDispatchesUnansweredAtIdle
} from './claude-command-lifecycle'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { forgetRetiredWaiter, forgetWaiter } from '../dispatch/claude-structured-dispatch-waiters'
import { settleCancelledClaudeDispatchWaiters } from '../dispatch/claude-structured-dispatch'
import {
  claudeHasReplayContent,
  readClaudeMessageEnvelope
} from '../journal/claude-structured-item-translation'
import type {
  ClaudeDispatchWaiter,
  ClaudeHeldSendState,
  ClaudeLateDispatchOutcome
} from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { readClaudeFrameString } from '../startup/claude-structured-init-proof'
import { claudeDispatchContentKey } from '../dispatch/claude-structured-dispatch-content'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'

/** Settle provider-proven delivery independently of replay-row acceptance reconciliation. */
export type ClaudeLateDispatchSettlement = (input: ClaudeLateDispatchOutcome) => void

export type ClaudeReplayTurnOrigin = {
  requestedAt: number | null
  clientMessageId: string | null
}

export function resolveClaudeReplayTurn(
  session: ClaudeSession,
  message: Record<string, unknown>,
  onSettledLate?: ClaudeLateDispatchSettlement,
  answersSends?: ClaudeTurnAnswers
): ClaudeReplayTurnOrigin | null {
  if (message.type === 'command_lifecycle') {
    session.sendCorrelation = 'lifecycle'
    observeClaudeCommandLifecycle(session, message, onSettledLate)
    return null
  }
  if (claudeSessionStateEndsTurn(message)) {
    releaseClaudeDispatchesUnansweredAtIdle(session, onSettledLate)
    return null
  }
  const envelope = readClaudeMessageEnvelope(message)
  const isUserReplay =
    envelope?.role === 'user' &&
    message.parent_tool_use_id === null &&
    claudeHasReplayContent(envelope)
  const isCompletedCommand = message.type === 'result'
  if (
    (!isUserReplay && !isCompletedCommand) ||
    readClaudeFrameString(message, 'session_id') !== session.providerSessionId
  ) {
    return null
  }
  const uuid = readClaudeFrameString(message, 'uuid')
  if (!uuid) {
    return null
  }

  // Explicit correlation outranks content and queue order across identical prompts and timeout boundaries.
  const userMessageUuid = readClaudeFrameString(message, 'user_message_uuid')
  // Each folded send settles under its own UUID, never a shared result-frame alias.
  const resultUserMessageUuids =
    isCompletedCommand && answersSends !== 'none'
      ? (answersSends ?? claudeResultUserMessageUuids(message))
      : []
  for (const member of resultUserMessageUuids) {
    if (member === userMessageUuid) {
      continue
    }
    const live = session.dispatchWaiters.find((candidate) => candidate.sentUuid === member)
    if (live) {
      settleWaiter(session, live, member, onSettledLate, answeredTurnFor(session, live))
      continue
    }
    const late = session.retiredDispatchWaiters.find((candidate) => candidate.sentUuid === member)
    if (late) {
      forgetRetiredWaiter(session, late)
      recoverLateIdentity(session, late, member, false, onSettledLate)
    }
  }
  if (userMessageUuid) {
    const exact = session.dispatchWaiters.find(
      (candidate) => candidate.sentUuid === userMessageUuid
    )
    if (exact) {
      // A Stop before Claude checked the prompt ends it unechoed; Claude lists it as dropped, never run.
      if (
        isCompletedCommand &&
        message.terminal_reason === 'aborted_streaming' &&
        !exact.acceptsResult
      ) {
        settleCancelledClaudeDispatchWaiters(session, [exact.sentUuid], onSettledLate)
        return null
      }
      return settleLiveDispatch(session, exact, uuid, isUserReplay, onSettledLate)
    }
    const retired = session.retiredDispatchWaiters.find(
      (candidate) => candidate.sentUuid === userMessageUuid
    )
    if (retired) {
      forgetRetiredWaiter(session, retired)
      recoverLateIdentity(session, retired, uuid, isUserReplay, onSettledLate)
      return null
    }
    return null
  }
  if (resultUserMessageUuids.length > 0) {
    // An explicit list is complete; queue order must not claim unnamed sends.
    return null
  }

  const exact = session.dispatchWaiters.find((candidate) => candidate.sentUuid === uuid)
  if (exact) {
    return settleLiveDispatch(session, exact, uuid, isUserReplay, onSettledLate)
  }
  const retired = session.retiredDispatchWaiters.find((candidate) => candidate.sentUuid === uuid)
  if (retired) {
    forgetRetiredWaiter(session, retired)
    recoverLateIdentity(session, retired, uuid, isUserReplay, onSettledLate)
    return null
  }

  if (isUserReplay) {
    // Older CLIs may mint replay UUIDs; join by content only when exactly one send, live or retired, has it.
    if (!session.replayContentFallbackBlocked) {
      const replayContentKey = claudeDispatchContentKey(envelope.content)
      const sentSameContent = (candidate: ClaudeDispatchWaiter) =>
        candidate.replayContentKey === replayContentKey
      const live = session.dispatchWaiters.filter(sentSameContent)
      const late = session.retiredDispatchWaiters.filter(sentSameContent)
      if (live.length === 1 && late.length === 0) {
        return settleLiveDispatch(session, live[0]!, uuid, true, onSettledLate)
      }
      if (session.dispatchWaiters.length === 0 && late.length === 1) {
        forgetRetiredWaiter(session, late[0]!)
        recoverLateIdentity(session, late[0]!, uuid, true, onSettledLate)
      }
    }
    return null
  }
  // Only unnamed results remain. Eviction makes queue-order joins unsafe.
  const current = session.dispatchWaiters[0]
  if (!current?.acceptsResult || session.replayContentFallbackBlocked) {
    return null
  }
  if (
    answersSends === 'none' &&
    current.sentUuid === session.translator?.turnCycle.command?.sentUuid
  ) {
    return null
  }
  // A retired waiter that can still match by result or content makes queue order ambiguous.
  if (
    session.retiredDispatchWaiters.some(
      (candidate) => candidate.acceptsResult || candidate.replayContentKey !== ''
    )
  ) {
    return null
  }
  settleWaiter(session, current, uuid, onSettledLate)
  return null
}

/** Safely matched echoes inherit cycle ownership independently of their delivery UUID. */
function settleLiveDispatch(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  isUserReplay: boolean,
  onSettledLate?: ClaudeLateDispatchSettlement
): ClaudeReplayTurnOrigin | null {
  const joinsTurn =
    session.translator?.turnCycle.ownsLiveProviderCycle === true ||
    (waiter.steers === true && session.translator?.currentTurnId != null)
  if (isUserReplay && joinsTurn) {
    session.translator?.turnCycle.confirmProviderCycle()
  }
  settleWaiter(
    session,
    waiter,
    uuid,
    onSettledLate,
    joinsTurn ? answeredTurnFor(session, waiter) : undefined
  )
  return isUserReplay && !joinsTurn
    ? { requestedAt: waiter.requestedAt, clientMessageId: waiter.clientMessageId }
    : null
}

/** The provider's current turn; output can open it for this send before the echo arrives. */
function answeredTurnFor(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter
): AgentJournalAnsweredTurnIdentity | undefined {
  const cycle = session.translator?.turnCycle
  const turn = cycle?.identity
  if (!turn) {
    return undefined
  }
  const openedTurn =
    waiter.clientMessageId !== null &&
    cycle.userItemId === agentJournalSubmissionKey(waiter.clientMessageId)
  return { turn, via: openedTurn ? 'start' : 'steer' }
}

function settleWaiter(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  onSettledLate?: ClaudeLateDispatchSettlement,
  answeredInTurn?: AgentJournalAnsweredTurnIdentity
): void {
  forgetWaiter(session, waiter)
  session.latestReadDispatchSequence = Math.max(
    session.latestReadDispatchSequence,
    waiter.dispatchSequence
  )
  waiter.settledUuid = uuid
  waiter.resolve(uuid)
  // Admission already returned; this replay settles delivery.
  if (waiter.clientMessageId) {
    onSettledLate?.({
      clientMessageId: waiter.clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: session.providerSessionId, uuid },
      ...(answeredInTurn ? { answeredInTurn } : {})
    })
  }
}

function recoverLateIdentity(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  isUserReplay: boolean,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  if (!isUserReplay && !waiter.acceptsResult) {
    return
  }
  // Retired replays settle delivery without reopening turns.
  if (waiter.clientMessageId) {
    onSettledLate?.({
      clientMessageId: waiter.clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: session.providerSessionId, uuid }
    })
  }
}

/** Retain send ownership until publication and its delivery receipts have both settled. */
export function withClaudeReplaySettlements(
  session: ClaudeHeldSendState | null,
  settlements: ClaudeLateDispatchOutcome[],
  publish: () => void,
  report: (settlement: ClaudeLateDispatchOutcome) => void
): void {
  const reported = session?.unreportedSettlements
  if (session && settlements.length > 0) {
    session.unreportedSettlements = new Set([
      ...(reported ?? []),
      ...settlements.map((settlement) => settlement.clientMessageId)
    ])
  }
  try {
    publish()
  } finally {
    try {
      for (const settlement of settlements) {
        report(settlement)
      }
    } finally {
      if (session && session.unreportedSettlements !== reported) {
        session.unreportedSettlements = reported
        session.noteHeldSendsMoved?.()
      }
    }
  }
}
