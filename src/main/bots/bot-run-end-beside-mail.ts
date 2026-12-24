import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { StructuredAgentSessionSendTurn } from '../../shared/structured-agent-session-send-turn'

/** Workers' mail goes into a run's running turn, whose answer is still the run's. Silence is not: it
 *  may answer only the mail, so the run says its result is missing instead of passing as quiet. */
export function runEndBesideMail<
  T extends { outcome: AgentJournalTurnOutcome; message: string } | { waitingSince: unknown }
>(placed: StructuredAgentSessionSendTurn, end: T): T | { unavailable: 'shared' } {
  return placed.kind === 'shared' &&
    placed.openedBesideMail &&
    'outcome' in end &&
    end.outcome === 'success' &&
    (!end.message.trim() || isQuietBotResult(end.message))
    ? { unavailable: 'shared' }
    : end
}
