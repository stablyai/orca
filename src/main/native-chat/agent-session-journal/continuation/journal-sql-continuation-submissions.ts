import type Database from '../../../sqlite/sync-database'
import type { SqliteBindings, SqliteRow } from '../../../sqlite/sqlite-statement'
import type { JournalContinuationBoundary, JournalContinuationContext } from '../journal-reads'

const PAGE = 256

export type ContinuationSubmissionRow = {
  submittedAt: number
  ordinal: number
  messageId: string
  payloadJson: string
  bytes: number
}

/** Correlated lookup for a user message's current submission via the unique `item_id` index. */
export function continuationSubmissionColumnSql(clear: number): string {
  return `CASE WHEN items.kind='message' AND items.message_role='user' THEN (
    SELECT s.submitted_at || ',' || s.ordinal || ',' || json_quote(s.message_id) || char(10) || s.payload_json
    FROM journal_submission_attempts AS s INDEXED BY journal_submission_item
    WHERE s.session_id=items.session_id AND s.epoch=items.epoch AND s.current=1
      AND s.item_id=items.item_id
      ${clear > 0 ? 'AND s.accepted_sequence>?' : ''}
      AND s.message_id<>?
    LIMIT 1
  ) END`
}

export function continuationSubmissionParams(
  clear: number,
  boundary: JournalContinuationBoundary
): SqliteBindings {
  return clear > 0 ? [clear, boundary.excludeSubmission] : [boundary.excludeSubmission]
}

export function parsePackedContinuationSubmission(
  packed: unknown
): ContinuationSubmissionRow | null {
  if (typeof packed !== 'string') {
    return null
  }
  const sep = packed.indexOf('\n')
  if (sep === -1) {
    return null
  }
  const payloadJson = packed.slice(sep + 1)
  const header: unknown = JSON.parse(`[${packed.slice(0, sep)}]`)
  if (!Array.isArray(header) || header.length < 3) {
    return null
  }
  return {
    submittedAt: Number(header[0]),
    ordinal: Number(header[1]),
    messageId: String(header[2]),
    payloadJson,
    bytes: Buffer.byteLength(payloadJson, 'utf8')
  }
}

export function sortContinuationSubmissions(
  rows: ContinuationSubmissionRow[]
): JournalContinuationContext['submissions'] {
  rows.sort(
    (left, right) =>
      left.submittedAt - right.submittedAt ||
      left.ordinal - right.ordinal ||
      (left.messageId < right.messageId ? -1 : left.messageId > right.messageId ? 1 : 0)
  )
  return rows.map((row) => JSON.parse(row.payloadJson))
}

export function readAllContinuationSubmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number
): JournalContinuationContext['submissions'] {
  const prefix = [target.sessionId, target.epoch] as const
  const submissions: JournalContinuationContext['submissions'][number][] = []
  for (let after: SqliteBindings = []; ;) {
    const rows = db
      .prepare(`SELECT payload_json, submitted_at, ordinal, message_id
      FROM journal_submission_attempts INDEXED BY journal_submission_order
      WHERE session_id=? AND epoch=? AND current=1
        ${clear > 0 ? 'AND accepted_sequence>?' : ''}
        ${after.length ? 'AND (submitted_at, ordinal, message_id)>(?, ?, ?)' : ''}
      ORDER BY submitted_at ASC, ordinal ASC, message_id ASC LIMIT ?`)
      .all(...prefix, ...(clear > 0 ? [clear] : []), ...after, PAGE)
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
