import { readJournalSqlGoalRows } from './journal-sql-item-reads'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { agentSessionThreadGoalStartsTurns } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal'

/** A dead generation cannot start the next goal turn. */
export function journalSqlGoalContinues(
  context: JournalSqlStatusContext,
  liveFence: number | null
): boolean {
  return (
    liveFence !== null &&
    agentSessionThreadGoalStartsTurns(
      readJournalSqlGoalRows(context.scope.db, context.scope.prefix)[0]
    )
  )
}
