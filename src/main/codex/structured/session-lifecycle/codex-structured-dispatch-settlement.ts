import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { settleCodexRequestEndWaiters } from '../turns/codex-request-end-wait'
import type { CodexSession } from './codex-structured-session-state'

/**
 * Ends a send: wakes a Stop waiting on it, then lets predictions resume a held-back sample or show
 * a reply it held, which only a rejected send leaves current (it started no turn).
 */
export function settleCodexDispatch(
  session: CodexSession,
  sessionId: string,
  outcome: AgentSessionDispatchOutcome | undefined,
  predictions: Pick<CodexComposerPredictions, 'dispatchSettled'>
): void {
  session.dispatchPending = false
  settleCodexRequestEndWaiters(session)
  predictions.dispatchSettled(sessionId, outcome?.state === 'rejected')
}
