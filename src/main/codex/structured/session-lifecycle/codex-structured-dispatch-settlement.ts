import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { settleCodexRequestEndWaiters } from '../turns/codex-request-end-wait'
import type { CodexSession } from './codex-structured-session-state'

/**
 * Runs a send with the session marked pending, then wakes a Stop waiting on it and lets predictions
 * resume a held-back sample or show a reply it held, which only a rejected send leaves current (it
 * started no turn). A send refused before it reached Codex, as on cancellation, is rejected too;
 * any other failure may have reached Codex and counts as unknown.
 */
export async function runCodexDispatch(
  session: CodexSession,
  sessionId: string,
  predictions: Pick<CodexComposerPredictions, 'dispatchSettled'>,
  send: () => Promise<AgentSessionDispatchOutcome>
): Promise<AgentSessionDispatchOutcome> {
  session.dispatchPending = true
  let rejected = false
  try {
    const outcome = await send()
    rejected = outcome.state === 'rejected'
    return outcome
  } catch (error) {
    rejected =
      error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome?.state === 'rejected'
    throw error
  } finally {
    session.dispatchPending = false
    settleCodexRequestEndWaiters(session)
    predictions.dispatchSettled(sessionId, session, rejected)
  }
}
