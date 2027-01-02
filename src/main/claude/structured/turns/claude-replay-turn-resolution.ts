import {
  observeClaudeCommandLifecycle,
  releaseClaudeDispatchesUnansweredAtIdle
} from './claude-command-lifecycle'
import { claudeBetweenCycles, claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { forgetRetiredWaiter, forgetWaiter } from '../dispatch/claude-structured-dispatch-waiters'
import {
  releaseClaudeDispatchWaitersInDoubt,
  settleCancelledClaudeDispatchWaiters
} from '../dispatch/claude-structured-dispatch'
import { DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED } from '../../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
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
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import { claudeDispatchContentKey } from '../dispatch/claude-structured-dispatch-content'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalAnsweredTurnIdentity } from '#shared/agent-session/journal/agent-session-journal-types'

/** Settle provider-proven delivery independently of replay-row acceptance reconciliation. */
export type ClaudeLateDispatchSettlement = (input: ClaudeLateDispatchOutcome) => void

export type ClaudeReplayTurnOrigin = {
  requestedAt: number | null
  clientMessageId: string | null
}

export function resolveClaudeReplayTurn(
  session: ClaudeSession,
  message: Record<string, unknown>,
  onSettledLate?: ClaudeLateDispatchSettlement
): ClaudeReplayTurnOrigin | null {
  if (message.type === 'command_lifecycle') {
    observeClaudeCommandLifecycle(session, message, onSettledLate)
    return null
  }
  session.betweenCycles = claudeBetweenCycles(message) ?? session.betweenCycles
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
  const resultUserMessageUuids = isCompletedCommand ? claudeResultUserMessageUuids(message) : []
  // A Stop before Claude checked a prompt ends it unechoed; Claude lists it as dropped, never run.
  const dropped = isCompletedCommand && message.terminal_reason === 'aborted_streaming'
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
      settleRetiredDispatch(session, late, member, false, !dropped, onSettledLate)
    }
  }
  if (userMessageUuid) {
    const exact = session.dispatchWaiters.find(
      (candidate) => candidate.sentUuid === userMessageUuid
    )
    if (exact) {
      if (dropped && !exact.acceptsResult) {
        if (exact.sentBeforeReopen) {
          releaseClaudeDispatchWaitersInDoubt(
            session,
            [exact],
            DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
            onSettledLate
          )
        } else {
          settleCancelledClaudeDispatchWaiters(session, [exact.sentUuid], onSettledLate)
        }
        return null
      }
      return settleLiveDispatch(session, exact, uuid, isUserReplay, onSettledLate)
    }
    const retired = session.retiredDispatchWaiters.find(
      (candidate) => candidate.sentUuid === userMessageUuid
    )
    if (retired) {
      return settleRetiredDispatch(session, retired, uuid, isUserReplay, !dropped, onSettledLate)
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
    return settleRetiredDispatch(session, retired, uuid, isUserReplay, isUserReplay, onSettledLate)
  }

  if (isUserReplay) {
    // Older CLIs may mint replay UUIDs; join by content only when exactly one send, live or retired, has it.
    const replayContentKey = claudeDispatchContentKey(envelope.content)
    const sentSameContent = (candidate: ClaudeDispatchWaiter) =>
      candidate.replayContentKey === replayContentKey
    const live = session.dispatchWaiters.filter(sentSameContent)
    const late = session.retiredDispatchWaiters.filter(sentSameContent)
    if (!session.replayContentFallbackBlocked) {
      if (live.length === 1 && late.length === 0) {
        return settleLiveDispatch(session, live[0]!, uuid, true, onSettledLate)
      }
      if (session.dispatchWaiters.length === 0 && late.length === 1) {
        return settleRetiredDispatch(session, late[0]!, uuid, true, true, onSettledLate)
      }
    }
    // This may be a pre-reopen send under a new UUID: idle then releases those with no reported state.
    if (
      live.length + late.length === 0 &&
      message.isReplay === true &&
      keptClaudeAgentRelay(session.connection)?.reportsMessageStates === false
    ) {
      session.latestReadDispatchSequence = Math.max(session.latestReadDispatchSequence, 1)
    }
    return null
  }
  const current = session.dispatchWaiters[0]
  if (isCompletedCommand && !current?.acceptsResult) {
    return null
  }
  if (current?.commandLifecycle === 'queued' && current === openCommandWaiter(session)) {
    return null
  }
  // Any non-UUID-only retired waiter makes queue-order correlation ambiguous for uncorrelated legacy results.
  if (
    isCompletedCommand &&
    session.retiredDispatchWaiters.some(
      (candidate) => candidate.acceptsResult || candidate.replayContentKey !== ''
    )
  ) {
    return null
  }
  // Eviction makes later queue-order joins unsafe.
  if (isCompletedCommand && session.replayContentFallbackBlocked) {
    return null
  }
  const waiter = uuid ? session.dispatchWaiters[0] : undefined
  if (waiter && uuid) {
    settleWaiter(session, waiter, uuid, onSettledLate)
    return isUserReplay
      ? { requestedAt: waiter.requestedAt, clientMessageId: waiter.clientMessageId }
      : null
  }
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
  const ownsLiveProviderCycle = session.translator?.turnCycle.ownsLiveProviderCycle === true
  const joinsTurn =
    ownsLiveProviderCycle || (waiter.steers === true && session.translator?.currentTurnId != null)
  if (isUserReplay && joinsTurn) {
    session.translator?.turnCycle.confirmProviderCycle()
    // CLIs without `command_lifecycle` name a turn's opener only here, after its first output.
    if (
      waiter.clientMessageId &&
      !waiter.commandLifecycle &&
      ownsLiveProviderCycle &&
      waiter.openTurnIdAtSend !== session.translator?.currentTurnId
    ) {
      session.translator?.turnCycle.anchorToOpeningSend({
        clientMessageId: waiter.clientMessageId,
        ...(waiter.requestedAt === null ? {} : { requestedAt: waiter.requestedAt })
      })
    }
  }
  settleWaiter(
    session,
    waiter,
    uuid,
    onSettledLate,
    joinsTurn ? answeredTurnFor(session, waiter) : undefined
  )
  // Reattaching moves pending sends back to the live queue, but their echoes can still be late.
  const late = session.betweenCycles && (waiter.retired || waiter.sentBeforeReopen)
  return isUserReplay && !joinsTurn && !late
    ? { requestedAt: waiter.requestedAt, clientMessageId: waiter.clientMessageId }
    : null
}

/** Whether a turn end is the open command's own, or arrives while Claude still holds the command
 *  queued. Undefined when Claude says neither. */
export type ClaudeCommandAnswer = 'own' | 'waits'

function openCommandWaiter(session: ClaudeSession): ClaudeDispatchWaiter | undefined {
  const command = session.translator?.turnCycle.command
  return command
    ? session.dispatchWaiters.find((waiter) => waiter.sentUuid === command.sentUuid)
    : undefined
}

/** Read at receipt: replay removes waiters, and journal delivery can be deferred. */
export function claudeCommandAnswer(
  session: ClaudeSession,
  message: Record<string, unknown>
): ClaudeCommandAnswer | undefined {
  const waiter = openCommandWaiter(session)
  if (!waiter?.commandLifecycle) {
    return undefined
  }
  if (
    readClaudeFrameString(message, 'user_message_uuid') === waiter.sentUuid ||
    claudeResultUserMessageUuids(message).includes(waiter.sentUuid)
  ) {
    return 'own'
  }
  return waiter.commandLifecycle === 'queued' ? 'waits' : undefined
}

function claudeResultUserMessageUuids(message: Record<string, unknown>): string[] {
  const uuids = message.user_message_uuids
  return Array.isArray(uuids)
    ? uuids.filter((member): member is string => typeof member === 'string' && member.length > 0)
    : []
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

/** A send whose echo comes late opens or joins a turn like any other, unless Claude is between
 *  cycles: it is done with that send, so no end would come for the turn. */
function settleRetiredDispatch(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  isUserReplay: boolean,
  wasRead: boolean,
  onSettledLate?: ClaudeLateDispatchSettlement
): ClaudeReplayTurnOrigin | null {
  forgetRetiredWaiter(session, waiter)
  if (isUserReplay) {
    return settleLiveDispatch(session, waiter, uuid, true, onSettledLate)
  }
  if (wasRead || waiter.acceptsResult) {
    settleWaiter(session, waiter, uuid, onSettledLate, answeredTurnFor(session, waiter))
  }
  return null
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
