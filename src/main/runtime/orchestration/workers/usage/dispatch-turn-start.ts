import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { OrchestrationDbConnection } from '../../db/orchestration-db'

/** A message began a chat turn. When it is a Dispatch's task, that Dispatch's usage counts from here,
 *  not from when the task was queued behind the chat's earlier work. The first hand-over stays: a
 *  retry of the same task still belongs to this Dispatch. */
export function noteDispatchTurnStart(
  openDb: () => OrchestrationDbConnection | null,
  message: Pick<AgentJournalMessageItem, 'from'>,
  now = Date.now()
): void {
  const task = message.from?.orchestration
  if (task?.message !== 'task') {
    return
  }
  try {
    openDb()
      ?.db.prepare(
        `UPDATE dispatch_contexts SET turn_started_at = ?
          WHERE id = ? AND turn_started_at IS NULL AND completed_at IS NULL`
      )
      .run(new Date(now).toISOString(), task.dispatchId)
  } catch (error) {
    // The turn goes on; without a start, this Dispatch's usage is recorded as unknown.
    console.warn('[orchestration] recording when a worker turn began failed', error)
  }
}
