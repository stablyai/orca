import {
  botBudgetRemoteSourceId,
  readBotBudgetRemoteSource,
  type BotBudgetRemoteSource
} from '#shared/bots/bot-budget-remote-source'
import type { OrchestrationDbConnection } from '../orchestration-db'

export type BotBudgetRemoteWork = BotBudgetRemoteSource & {
  sendAttempt: number
  creatorSessionId: string | null
  creatorHandle: string | null
  creatorPaneKey: string | null
}

export type BotBudgetRemoteAttempt = {
  sourceId: string
  /** The newest send whose worker is proven over; null while it may still run. */
  endedThrough: number | null
  refusedSends: { sendAttempt: number; refusedAt: number }[]
}

export type BotBudgetWork = { dispatchIds: string[]; remoteAttempts: BotBudgetRemoteAttempt[] }

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Dispatches that may still spend, and what is proven about the remote starts in `sourceIds`. */
export function readBotBudgetWork(
  connection: OrchestrationDbConnection,
  { sourceIds }: { sourceIds: readonly string[] }
): BotBudgetWork {
  const dispatchIds = connection.db
    .prepare(
      `SELECT id FROM dispatch_contexts INDEXED BY idx_dispatch_status
         WHERE status IN ('pending', 'dispatched')
       UNION SELECT owner_dispatch_id AS id
         FROM worker_terminal_resources INDEXED BY idx_worker_terminal_budget_active
         WHERE release_state <> 'released'`
    )
    .all()
    .flatMap((row) => text(row.id) ?? [])
  const refusals = connection.db.prepare(
    `SELECT send_attempt, refused_at FROM remote_placement_send_attempts
     WHERE task_id = ? AND conversation_id = ? AND request_key = ?
       AND state = 'refused' AND refused_at IS NOT NULL`
  )
  const remoteAttempts = sourceIds.flatMap((sourceId) => {
    const source = readBotBudgetRemoteSource(sourceId)
    if (!source) {
      return []
    }
    const refusedSends = refusals
      .all(source.taskId, source.conversationId, source.requestKey)
      .map((row) => ({ sendAttempt: Number(row.send_attempt), refusedAt: Number(row.refused_at) }))
    return [{ sourceId, endedThrough: readEndedThrough(connection, source), refusedSends }]
  })
  return { dispatchIds, remoteAttempts }
}

/** Remote starts that may still spend: unanswered, or answered with a worker not proven stopped. */
export function readBotBudgetRemoteWork(
  connection: OrchestrationDbConnection
): BotBudgetRemoteWork[] {
  const columns =
    'p.conversation_id,p.task_id,p.request_key,p.send_attempt,p.creator_orca_session_id,p.creator_handle,p.creator_pane_key'
  return connection.db
    .prepare(
      `SELECT ${columns} FROM remote_placements p INDEXED BY idx_remote_placement_budget_reserved
         WHERE p.state = 'reserved' AND p.never_sent_at IS NULL
       UNION ALL SELECT ${columns}
         FROM remote_dispatches r INDEXED BY idx_remote_dispatch_budget_unproven
         CROSS JOIN remote_placements p INDEXED BY idx_remote_placement_budget_dispatch
           ON p.dispatch_id = r.dispatch_id
         WHERE p.state = 'accepted' AND p.never_sent_at IS NULL
           AND (r.worker_state IS NULL OR r.worker_state <> 'stopped')
       UNION ALL SELECT ${columns}
         FROM remote_placements p INDEXED BY idx_remote_placement_budget_unknown
         WHERE p.state = 'accepted' AND p.dispatch_id IS NULL AND p.never_sent_at IS NULL`
    )
    .all()
    .map((row) => ({
      conversationId: String(row.conversation_id),
      taskId: String(row.task_id),
      requestKey: String(row.request_key),
      sendAttempt: Number(row.send_attempt),
      creatorSessionId: text(row.creator_orca_session_id),
      creatorHandle: text(row.creator_handle),
      creatorPaneKey: text(row.creator_pane_key)
    }))
}

/** The Task's placed start, when `next` is another start of the Task and its worker is proven over. */
export function readEndedBotBudgetRemoteStart(
  connection: OrchestrationDbConnection,
  next: BotBudgetRemoteSource
): { sourceId: string; endedThrough: number } | null {
  const row = connection.db
    .prepare('SELECT conversation_id, request_key FROM remote_placements WHERE task_id = ?')
    .get(next.taskId)
  if (!row) {
    return null
  }
  const placed = {
    taskId: next.taskId,
    conversationId: String(row.conversation_id),
    requestKey: String(row.request_key)
  }
  if (placed.conversationId === next.conversationId && placed.requestKey === next.requestKey) {
    return null
  }
  const endedThrough = readEndedThrough(connection, placed)
  return endedThrough === null ? null : { sourceId: botBudgetRemoteSourceId(placed), endedThrough }
}

function readEndedThrough(
  connection: OrchestrationDbConnection,
  { taskId, conversationId, requestKey }: BotBudgetRemoteSource
): number | null {
  const row = connection.db
    .prepare(
      `SELECT p.send_attempt, p.never_sent_at, r.worker_state
         FROM remote_placements p
         LEFT JOIN remote_dispatches r ON p.state = 'accepted' AND r.dispatch_id = p.dispatch_id
         WHERE p.task_id = ?1 AND p.conversation_id = ?2 AND p.request_key = ?3
       UNION ALL SELECT replaced.send_attempt, NULL, r.worker_state
         FROM bot_budget_replaced_remote_attempts replaced
         LEFT JOIN remote_dispatches r
           ON r.dispatch_id = replaced.dispatch_id AND r.conversation_id = ?2
         WHERE replaced.task_id = ?1 AND replaced.conversation_id = ?2 AND replaced.request_key = ?3
           AND NOT EXISTS (SELECT 1 FROM remote_placements p
             WHERE p.task_id = ?1 AND p.conversation_id = ?2 AND p.request_key = ?3)
       LIMIT 1`
    )
    .get(taskId, conversationId, requestKey)
  return row && (row.never_sent_at !== null || row.worker_state === 'stopped')
    ? Number(row.send_attempt)
    : null
}
