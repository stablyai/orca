import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

export function hasClaudeReplayOpenerContender(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  turnId: string | null = null
): boolean {
  const competes = (other: ClaudeDispatchWaiter) =>
    other !== waiter &&
    !other.steers &&
    (turnId === null || other.priorTurnId !== turnId) &&
    !(
      waiter.commandLifecycle === 'started' &&
      other.commandLifecycle === 'queued' &&
      !other.echoUuid
    )
  return (
    session.replayContentFallbackBlocked ||
    session.dispatchWaiters.some(competes) ||
    session.retiredDispatchWaiters.some(competes)
  )
}

export function claudeReplayOpener(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  proof?: 'echo' | 'output' | 'result'
): AgentJournalAnsweredTurnIdentity | 'ambiguous' | undefined {
  const translator = session.translator
  if (!translator || waiter.steers || !waiter.clientMessageId || translator.commandTurnId) {
    return undefined
  }
  const cycle = translator.turnCycle
  const turn = cycle.ownsLiveProviderCycle ? cycle.identity : null
  const userItemId = agentJournalSubmissionKey(waiter.clientMessageId)
  if (turn && cycle.userItemId === userItemId) {
    return { turn, via: 'start' }
  }
  if (
    !proof ||
    (turn &&
      (waiter.priorTurnId === translator.currentTurnId ||
        cycle.userItemId !== agentJournalItemKey(turn)))
  ) {
    return undefined
  }
  if (proof === 'output' && cycle.outputInputUuid !== waiter.sentUuid) {
    return undefined
  }
  if (cycle.outputInputUuid !== null && cycle.outputInputUuid !== waiter.sentUuid) {
    return !turn && proof === 'echo' ? 'ambiguous' : undefined
  }
  if (
    proof === 'echo' &&
    cycle.outputInputUuid === null &&
    (waiter.echoUuid ||
      hasClaudeReplayOpenerContender(session, waiter, turn ? translator.currentTurnId : null))
  ) {
    // An exact echo proves delivery, but another send could have started this cycle.
    return 'ambiguous'
  }
  if (turn) {
    cycle.anchorStartedSend(userItemId, waiter.requestedAt)
    return { turn, via: 'start' }
  }
  return undefined
}
