import type { MessageRow, MessageType } from '../orchestration-records'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { MESSAGE_COLUMN_LIST, selectColumns } from '../row-column-lists'
import { exposeMessageListTimestamps } from '../utc-timestamp'

export const MAX_PUBLIC_INBOX_LIMIT = 1_000

export type PublicInboxMessageRow = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>

const PUBLIC_INBOX_MESSAGE_COLUMNS = [
  'id',
  'run_id',
  'delivery_contract',
  'from_handle',
  'to_handle',
  'subject',
  'body',
  'type',
  'priority',
  'thread_id',
  'payload',
  'read',
  'sequence',
  'created_at',
  'delivered_at',
  'sender_pane_key',
  'whole_offer_operation_id',
  'pointer_enter_pending',
  'pointer_pty_id',
  'pointer_process_incarnation'
] as const satisfies readonly (keyof PublicInboxMessageRow)[]

type UnprojectedPublicInboxColumn = Exclude<
  keyof PublicInboxMessageRow,
  (typeof PUBLIC_INBOX_MESSAGE_COLUMNS)[number]
>
const assertEveryPublicInboxColumnProjected: UnprojectedPublicInboxColumn extends never
  ? true
  : never = true
void assertEveryPublicInboxColumnProjected

const PUBLIC_INBOX_MESSAGE_COLUMN_LIST = selectColumns(PUBLIC_INBOX_MESSAGE_COLUMNS)

export function clampPublicInboxLimit(limit: number | undefined, fallback: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return fallback
  }
  const integer = Math.trunc(limit)
  if (integer < 1) {
    return 1
  }
  return Math.min(integer, MAX_PUBLIC_INBOX_LIMIT)
}

export function getInbox(
  this: OrchestrationDbConnection,
  limit = 20,
  runId?: string
): MessageRow[] {
  return exposeMessageListTimestamps(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST projects every MessageRow column.
    (runId === undefined
      ? this.db
          .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages ORDER BY sequence DESC LIMIT ?`)
          .all(limit)
      : // Why: an `(? IS NULL OR run_id = ?)` predicate hides idx_messages_run_sequence and scans the table.
        this.db
          .prepare(
            `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? ORDER BY sequence DESC LIMIT ?`
          )
          .all(runId, limit)) as MessageRow[]
  )
}

// History reads include all messages without marking them read.
export function getAllMessagesForHandle(
  this: OrchestrationDbConnection,
  toHandle: string,
  limit = 100,
  types?: MessageType[],
  runId?: string
): MessageRow[] {
  const typed = types && types.length > 0
  const typeFilter = typed ? `AND type IN (${types.map(() => '?').join(',')})` : ''
  const typeArgs = typed ? types : []
  // Why: splitting runId lets SQLite walk idx_messages_(run_)to_handle_sequence in order without a temp B-tree sort.
  const hasRunId = runId != null
  const sql = hasRunId
    ? `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? AND to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
    : `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
  const args = hasRunId ? [runId, toHandle, ...typeArgs, limit] : [toHandle, ...typeArgs, limit]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST projects every MessageRow column.
  return exposeMessageListTimestamps(this.db.prepare(sql).all(...args) as MessageRow[])
}

/** Bounded, explicit-column public inbox read safe for the orchestration reader worker (#52682). */
export function readPublicOrchestrationInbox(
  connection: OrchestrationDbConnection,
  args: { toHandle?: string; limit?: number; runId?: string }
): PublicInboxMessageRow[] {
  const { toHandle, runId } = args
  const boundLimit = clampPublicInboxLimit(args.limit, toHandle !== undefined ? 100 : 20)
  if (toHandle !== undefined) {
    const rows =
      runId !== undefined
        ? connection.db
            .prepare(
              `SELECT ${PUBLIC_INBOX_MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? AND to_handle = ? ORDER BY sequence DESC LIMIT ?`
            )
            .all(runId, toHandle, boundLimit)
        : connection.db
            .prepare(
              `SELECT ${PUBLIC_INBOX_MESSAGE_COLUMN_LIST} FROM messages WHERE to_handle = ? ORDER BY sequence DESC LIMIT ?`
            )
            .all(toHandle, boundLimit)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PUBLIC_INBOX_MESSAGE_COLUMN_LIST projects every PublicInboxMessageRow column.
    return exposeMessageListTimestamps(rows as PublicInboxMessageRow[])
  }
  const rows =
    runId !== undefined
      ? connection.db
          .prepare(
            `SELECT ${PUBLIC_INBOX_MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? ORDER BY sequence DESC LIMIT ?`
          )
          .all(runId, boundLimit)
      : connection.db
          .prepare(
            `SELECT ${PUBLIC_INBOX_MESSAGE_COLUMN_LIST} FROM messages ORDER BY sequence DESC LIMIT ?`
          )
          .all(boundLimit)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PUBLIC_INBOX_MESSAGE_COLUMN_LIST projects every PublicInboxMessageRow column.
  return exposeMessageListTimestamps(rows as PublicInboxMessageRow[])
}
