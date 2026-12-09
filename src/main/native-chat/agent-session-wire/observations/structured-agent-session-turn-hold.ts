import { structuredAgentSessionAwaitsAnswer } from '../../../../shared/agent-session/view/structured-agent-session-async-questions'
import {
  foldAgentLeadStatus,
  heldTurnCountsAsFinished
} from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import {
  agentChildWorkLiveness,
  type AgentChildWorkLivenessCandidate
} from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import type { StructuredAgentSessionLatestRequest } from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { onlyQuestions } from './structured-agent-session-prompt-hold'

/** What holds a turn's end: another saved account that may take a usage-limit failure over, a
 *  continuing goal, or running workers (the combined row would not be done). Null when it is
 *  finished now. */
export function structuredAgentSessionTurnHold(
  state: StructuredAgentSessionStatusState,
  request: StructuredAgentSessionLatestRequest,
  // Read only when the end could be held.
  readChildWork: () => readonly AgentChildWorkLivenessCandidate[] | undefined,
  readAsyncQuestionsSkippedThrough: () => string | undefined,
  switchHoldsEnd?: () => boolean
): 'switch' | 'goal' | 'workers' | null {
  if (request.outcome === 'failure' && switchHoldsEnd?.()) {
    return 'switch'
  }
  if (request.outcome !== 'success' || state.summary.status === 'attention') {
    return null
  }
  // An open async question pauses the goal on the user, so it is news now.
  if (
    state.goalContinues &&
    !structuredAgentSessionAwaitsAnswer(
      state.summary.openAsyncQuestion,
      readAsyncQuestionsSkippedThrough()
    )
  ) {
    return 'goal'
  }
  const held = foldAgentLeadStatus({
    leadState: 'done',
    childWorkLiveness: agentChildWorkLiveness(readChildWork())
  })
  return held.stateName !== 'done' &&
    !heldTurnCountsAsFinished(held, request.outcome, request.selfStarted === true)
    ? 'workers'
    : null
}

/** The completion event a settled (or held) turn end announces. */
export function turnCompletionOf(
  sessionId: string,
  session: { params: { location: AgentSessionRecord['location'] } },
  state: StructuredAgentSessionStatusState,
  turnId: string,
  outcome: AgentSessionTurnCompletion['outcome'],
  completedAt: number
): AgentSessionTurnCompletion {
  return {
    scope: session.params.location,
    sessionId,
    turnId,
    outcome,
    completedAt,
    // Include attention here: remote clients receive status and completion streams unordered.
    ...(state.summary.status === 'attention'
      ? {
          awaitingUser: true as const,
          ...onlyQuestions(state.summary.attentionAsksOnlyQuestions)
        }
      : {}),
    ...(state.turnFailure ? { failure: state.turnFailure } : {}),
    ...(state.quiet ? { quiet: true as const } : {})
  }
}
