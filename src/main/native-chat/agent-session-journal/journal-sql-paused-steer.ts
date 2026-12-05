// A send the pause refused before it reached the agent, while a provider turn ran (steered into it):
// it never ran, so that turn stays the chat's latest request and its own end is the one announced.
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlStatusContext } from './journal-sql-status-context'

export function journalSqlPausedWithinTurn(
  state: Pick<JournalSqlStatusContext, 'select'>,
  floor: number,
  send: AgentJournalSubmission | undefined
): boolean {
  if (
    send?.dispatchState !== 'rejected' ||
    send.rejection?.kind !== 'selectionUnavailableAfterSignInChange'
  ) {
    return false
  }
  // Only for a paused send, so every other request keeps today's reads.
  const newest = state.select({ kind: 'turns', root: true, floor })[Symbol.iterator]().next().value
  const turn = readAgentJournalTurn(newest?.item.body)
  if (!turn || turn.startedAt === undefined || turn.startedAt > send.submittedAt) {
    return false
  }
  return (
    turn.state === 'running' || (turn.completedAt ?? 0) >= (send.resolvedAt ?? send.submittedAt)
  )
}
