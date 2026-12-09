import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

/** A scheduled prompt refused before dispatch keeps its reason after leaving the queue. */
export function botBudgetScheduledQueueFailure(
  card: Pick<QueuedMessageRow, 'body' | 'state' | 'returnedRejection'>
): AgentSessionFailureFact | null {
  if (card.state !== 'withdrawn' || card.body.origin !== 'automation-run') {
    return null
  }
  const failure = readAgentSessionFailureFact(card.returnedRejection)
  const refusal = failure?.refusal
  return failure?.kind === 'startFailed' &&
    failure.neverReachedAgent === true &&
    refusal?.code === 'agent_session_operation_invalid' &&
    (refusal.details?.reason === 'botBudgetExhausted' ||
      refusal.details?.reason === 'botBudgetAccountingUnavailable')
    ? failure
    : null
}
