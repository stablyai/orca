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
