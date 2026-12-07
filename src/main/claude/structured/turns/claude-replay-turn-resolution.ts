import {
  observeClaudeCommandLifecycle,
  releaseClaudeDispatchesUnansweredAtIdle,
  settleInterruptedClaudeInput
} from './claude-command-lifecycle'
import { claudeSessionStateEndsTurn } from './claude-session-state-turn-over'
import { isRootClaudeFrame } from './claude-turn-opening'
import {
  flushClaudeDispatchEchoes,
  forgetRetiredWaiter,
  settleClaudeDispatchWaiter as settleWaiter
} from '../dispatch/claude-structured-dispatch-waiters'
import {
  claudeHasReplayContent,
  readClaudeMessageEnvelope
} from '../journal/claude-structured-item-translation'
import type {
  ClaudeDispatchWaiter,
  ClaudeLateDispatchOutcome
} from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { readClaudeFrameString } from '../startup/claude-structured-init-proof'
import { claudeDispatchContentKey } from '../dispatch/claude-structured-dispatch-content'
import { claudeReplayOpener as startedTurn } from './claude-replay-opener'
import { claudeResultEndedStepEarly } from './claude-result-outcome'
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
  onSettledLate?: ClaudeLateDispatchSettlement
): ClaudeReplayTurnOrigin | null {
  const root = isRootClaudeFrame(message) && message.session_id === session.providerSessionId
  const origin = resolveClaudeDispatchFrame(session, message, onSettledLate)
  if (root && message.type === 'result') {
    flushClaudeDispatchEchoes(session, onSettledLate, (waiter) => {
      const opener = startedTurn(session, waiter, undefined)
      return opener === 'ambiguous' ? undefined : opener
    })
  }
  return origin
}

function resolveClaudeDispatchFrame(
  session: ClaudeSession,
  message: Record<string, unknown>,
  onSettledLate?: ClaudeLateDispatchSettlement
): ClaudeReplayTurnOrigin | null {
  if (message.type === 'command_lifecycle') {
    observeClaudeCommandLifecycle(session, message, onSettledLate)
    return null
  }
  if (claudeSessionStateEndsTurn(message)) {
    flushClaudeDispatchEchoes(session, onSettledLate)
    releaseClaudeDispatchesUnansweredAtIdle(session, onSettledLate)
    return null
  }
  if (
    message.type === 'system' &&
    message.subtype === 'init' &&
    isRootClaudeFrame(message) &&
    session.translator?.turnCycle.ownsLiveProviderCycle
  ) {
    flushClaudeDispatchEchoes(session, onSettledLate)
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
  // Each folded send settles under its own UUID, never a shared result-frame alias.
  const resultUserMessageUuids = isCompletedCommand ? claudeResultUserMessageUuids(message) : []
  const explicitInputUuid = readClaudeFrameString(message, 'user_message_uuid')
  const rootResult = isCompletedCommand && isRootClaudeFrame(message)
  const interrupted = isCompletedCommand && claudeResultEndedStepEarly(message)
  const outputInputUuid = session.translator?.turnCycle.outputInputUuid
  const listedOpener =
    rootResult &&
    !interrupted &&
    outputInputUuid &&
    resultUserMessageUuids.includes(outputInputUuid)
      ? outputInputUuid
      : null
  const userMessageUuid =
    explicitInputUuid ??
    (resultUserMessageUuids.length === 1 ? resultUserMessageUuids[0] : listedOpener)
  // A Stop list does not prove folded membership. The root result flushes any proven echoes below.
  for (const member of interrupted ? [] : resultUserMessageUuids) {
    if (member === userMessageUuid) {
      continue
    }
    const live = session.dispatchWaiters.find((candidate) => candidate.sentUuid === member)
    if (live) {
      const opener = startedTurn(session, live)
      settleWaiter(
        session,
        live,
        member,
        onSettledLate,
        opener && opener !== 'ambiguous' ? opener : joinedTurn(session)
      )
      continue
    }
    const late = session.retiredDispatchWaiters.find((candidate) => candidate.sentUuid === member)
    if (late) {
      forgetRetiredWaiter(session, late)
      recoverLateIdentity(session, late, member, false, onSettledLate)
    }
  }
  if (!userMessageUuid && resultUserMessageUuids.length > 0) {
    // An explicit list is complete; queue order must not claim unnamed sends.
    return null
  }
  const sentUuid = userMessageUuid ?? uuid
  const receiptUuid = userMessageUuid && !explicitInputUuid ? sentUuid : uuid
  const exact = session.dispatchWaiters.find((candidate) => candidate.sentUuid === sentUuid)
  if (exact) {
    if (interrupted) {
      settleInterruptedClaudeInput(
        session,
        exact,
        receiptUuid,
        Boolean(userMessageUuid) && message.terminal_reason === 'aborted_streaming',
        onSettledLate
      )
      return null
    }
    return settleLiveDispatch(
      session,
      exact,
      receiptUuid,
      isUserReplay,
      onSettledLate,
      isUserReplay ? 'echo' : rootResult && userMessageUuid ? 'result' : undefined
    )
  }
  const retired = session.retiredDispatchWaiters.find(
    (candidate) => candidate.sentUuid === sentUuid
  )
  if (retired) {
    forgetRetiredWaiter(session, retired)
    recoverLateIdentity(session, retired, receiptUuid, isUserReplay, onSettledLate)
    return null
  }
  if (userMessageUuid) {
    return null
  }

  if (isUserReplay) {
    // Older CLIs may mint replay UUIDs; join by content only with one match and no candidates across the timeout boundary.
    const replayContentKey = claudeDispatchContentKey(envelope.content)
    const hasContentMatchableRetired = session.retiredDispatchWaiters.some(
      (candidate) => candidate.replayContentKey !== ''
    )
    if (!session.replayContentFallbackBlocked && !hasContentMatchableRetired) {
      const compatible = session.dispatchWaiters.filter(
        (candidate) => candidate.replayContentKey === replayContentKey
      )
      if (compatible.length === 1 && !compatible[0]?.echoUuid) {
        const [candidate] = compatible
        return settleLiveDispatch(session, candidate!, uuid, true, onSettledLate)
      }
    } else if (!session.replayContentFallbackBlocked && session.dispatchWaiters.length === 0) {
      const lateCompatible = session.retiredDispatchWaiters.filter(
        (candidate) => candidate.replayContentKey === replayContentKey
      )
      if (lateCompatible.length === 1) {
        const [candidate] = lateCompatible
        forgetRetiredWaiter(session, candidate!)
        recoverLateIdentity(session, candidate!, uuid, true, onSettledLate)
        return null
      }
    }
    return null
  }
  const current = session.dispatchWaiters[0]
  if (!current?.acceptsResult || current.echoUuid) {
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
  if (current) {
    settleWaiter(session, current, uuid, onSettledLate)
  }
  return null
}

/** Safely matched echoes inherit cycle ownership independently of their delivery UUID. */
function settleLiveDispatch(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  uuid: string,
  isUserReplay: boolean,
  onSettledLate?: ClaudeLateDispatchSettlement,
  proof?: 'echo' | 'result'
): ClaudeReplayTurnOrigin | null {
  const opener = startedTurn(session, waiter, proof)
  if (opener === 'ambiguous') {
    waiter.echoUuid ??= uuid
    return null
  }
  if (opener) {
    settleWaiter(session, waiter, uuid, onSettledLate, opener)
    return null
  }
  const joinsTurn =
    session.translator?.turnCycle.ownsLiveProviderCycle === true ||
    (waiter.steers === true && session.translator?.currentTurnId != null)
  if (isUserReplay && joinsTurn) {
    session.translator?.turnCycle.confirmProviderCycle()
  }
  settleWaiter(session, waiter, uuid, onSettledLate, joinsTurn ? joinedTurn(session) : undefined)
  return isUserReplay && !joinsTurn
    ? { requestedAt: waiter.requestedAt, clientMessageId: waiter.clientMessageId }
    : null
}

function claudeResultUserMessageUuids(message: Record<string, unknown>): string[] {
  const uuids = message.user_message_uuids
  return Array.isArray(uuids)
    ? uuids.filter((member): member is string => typeof member === 'string' && member.length > 0)
    : []
}

/** The running turn a send joined: the provider's current turn, which another send opened. */
function joinedTurn(session: ClaudeSession): AgentJournalAnsweredTurnIdentity | undefined {
  const turn = session.translator?.turnCycle.identity
  return turn ? { turn, via: 'steer' } : undefined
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
