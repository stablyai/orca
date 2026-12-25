import type Database from '../../../sqlite/sync-database'
import type { SqliteBindings, SqliteRow } from '../../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalContinuationBoundary, JournalContinuationContext } from '../journal-reads'

const PAGE = 256

/** Fetch delivery metadata only for the selected user messages so old submissions cannot crowd them out.
 *  Found by message, not by acceptance: a failed send was never accepted. */
export function readSelectedItemSubmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  boundary: JournalContinuationBoundary | undefined,
  items: readonly AgentJournalRenderItem[]
): JournalContinuationContext['submissions'] {
  if (items.length === 0) {
    return []
  }
  const prefix = [target.sessionId, target.epoch] as const
  const stmt = db.prepare(`SELECT s.payload_json, s.submitted_at, s.ordinal, s.message_id
    FROM json_each(?) AS wanted
    CROSS JOIN journal_submission_attempts s INDEXED BY journal_submission_item
    WHERE s.session_id=? AND s.epoch=? AND s.current=1 AND s.item_id=wanted.value
      ${boundary ? 'AND s.message_id<>?' : ''}`)
  const rows: {
    submittedAt: number
    ordinal: number
    messageId: string
    payload: JournalContinuationContext['submissions'][number]
  }[] = []
  const itemIds = [
    ...new Set(
      items.flatMap(({ itemId, body }) =>
        body.kind === 'message' && body.role === 'user' ? [itemId] : []
      )
    )
  ]
  for (let offset = 0; offset < itemIds.length; offset += PAGE) {
    const batch = itemIds.slice(offset, offset + PAGE)
    const matched = stmt.all(
      JSON.stringify(batch),
      ...prefix,
      ...(boundary ? [boundary.excludeSubmission] : [])
    )
    for (const row of matched) {
      rows.push({
        submittedAt: Number(row.submitted_at),
        ordinal: Number(row.ordinal),
        messageId: String(row.message_id),
        payload: JSON.parse(String(row.payload_json))
      })
    }
  }
  rows.sort(
    (left, right) =>
      left.submittedAt - right.submittedAt ||
      left.ordinal - right.ordinal ||
      (left.messageId < right.messageId ? -1 : left.messageId > right.messageId ? 1 : 0)
  )
  return rows.map((row) => row.payload)
}

export function readAllContinuationSubmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string }
): JournalContinuationContext['submissions'] {
  const prefix = [target.sessionId, target.epoch] as const
  const submissions: JournalContinuationContext['submissions'][number][] = []
  for (let after: SqliteBindings = []; ;) {
    const rows = db
      .prepare(`SELECT payload_json, submitted_at, ordinal, message_id
      FROM journal_submission_attempts INDEXED BY journal_submission_order
      WHERE session_id=? AND epoch=? AND current=1
        ${after.length ? 'AND (submitted_at, ordinal, message_id)>(?, ?, ?)' : ''}
      ORDER BY submitted_at ASC, ordinal ASC, message_id ASC LIMIT ?`)
      .all(...prefix, ...after, PAGE)
    for (const row of rows) {
      submissions.push(JSON.parse(String(row.payload_json)))
    }
    const next = nextPage(rows, ['submitted_at', 'ordinal', 'message_id'])
    if (next.length === 0) {
      return submissions
    }
    after = next
  }
}

function nextPage(rows: readonly SqliteRow[], columns: readonly string[]): SqliteBindings {
  const last = rows.at(-1)
  return last && rows.length === PAGE ? columns.map((column) => last[column]) : []
}
