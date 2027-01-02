import type { SqliteRow } from '../../../sqlite/sqlite-statement'
// O(1) indexed SQLite lookups and bounded boundary merging for usage-limit status cuts.
import type Database from '../../../sqlite/sync-database'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalStatusItem } from './journal-status-items'
import {
  JOURNAL_PREDICTION_DENIED_STATUS_SQL,
  JOURNAL_TURN_WORK_KIND_SQL,
  JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL
} from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex, hasJournalTableIndex } from '../database/journal-sql-index-presence'

export * from '../continuation/journal-sql-continuation-boundary'

const POSITION = 'sequence,sequence_index,ordinal'
const REVERSE_POSITION = 'sequence DESC,sequence_index DESC,ordinal DESC'
const SCOPE = 'session_id=? AND epoch=? AND hidden=0'
const TURN = 'turn_item_id=? AND turn_item_id IS NOT NULL'
const REFUSAL = `root=1 AND kind='status' AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}`
const PROBE_LIMIT = 65

function compareRows(a: SqliteRow, b: SqliteRow): number {
  return (
    Number(a.sequence) - Number(b.sequence) ||
    Number(a.sequence_index) - Number(b.sequence_index) ||
    Number(a.ordinal) - Number(b.ordinal)
  )
}

function smallUsageLimitItem(
  scope: JournalSqlScope,
  turnItemId: string,
  bounds: string,
  bindings: number[]
): SqliteRow | undefined {
  for (const [index, predicate, args] of [
    ['journal_items_stop_turn', TURN, [turnItemId]],
    ['journal_items_kind', "kind='status'", []]
  ] as const) {
    const row = scope.db
      .prepare(`WITH slice AS MATERIALIZED (
      SELECT rowid FROM journal_items INDEXED BY ${index}
      WHERE ${SCOPE} AND ${predicate} LIMIT ${PROBE_LIMIT}
    )
    SELECT count(*) AS size, CASE WHEN count(*) < ${PROBE_LIMIT} THEN (
      SELECT item_id FROM slice CROSS JOIN journal_items ON journal_items.rowid=slice.rowid
      WHERE ${TURN} AND ${REFUSAL} ${bounds}
      ORDER BY ${POSITION} LIMIT 1
    ) END AS item_id FROM slice`)
      .get(...scope.prefix, ...args, turnItemId, ...bindings)!
    scope.work.rows += Number(row.size)
    if (row.size !== PROBE_LIMIT) {
      return row
    }
  }
  return undefined
}

function earliestUsageLimitItem(
  scope: JournalSqlScope,
  turnItemId: string,
  bounds: string,
  bindings: number[]
): string | null {
  const indexed = hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')
  const row =
    (!indexed && smallUsageLimitItem(scope, turnItemId, bounds, bindings)) ||
    scope.db
      .prepare(`SELECT item_id FROM journal_items
    INDEXED BY ${indexed ? 'journal_items_usage_limit_status' : 'journal_items_stop_turn'}
    WHERE ${SCOPE} AND ${TURN} AND ${REFUSAL} ${bounds}
    ORDER BY ${POSITION} LIMIT 1`)
      .get(...scope.prefix, turnItemId, ...bindings)
  if (typeof row?.item_id !== 'string') {
    return null
  }
  scope.examined(row)
  return row.item_id
}

function usageLimitOfRow(item: AgentJournalRenderItem | null | undefined) {
  const fact =
    item && isRootAgentJournalItem(item) && item.body.kind === 'status'
      ? readAgentSessionFailureFact(item.body.failure)
      : undefined
  if (fact?.kind !== 'usageLimitReached') {
    return null
  }
  const modelLimit = fact.detail?.text.toLowerCase().includes('usage limit for ')
  return { ...fact.usageLimit, ...(modelLimit && { codexModelLimit: true as const }) }
}

/** The usage limit a turn's own status rows report, whatever else is pending in the chat. */
export function readJournalSqlTurnUsageLimit(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0
): (AgentSessionUsageLimit & { codexModelLimit?: true }) | null {
  const id = earliestUsageLimitItem(
    state.scope,
    turnItemId,
    floor ? 'AND sequence>?' : '',
    floor ? [floor] : []
  )
  return usageLimitOfRow(id === null ? null : state.displayed(id))
}

/** The latest refusal for this turn, provided no later work in the same turn superseded it. */
export function readTerminalUsageLimitStatus(
  scope: JournalSqlScope,
  turnItemId: string
): { observedAt?: number } | null {
  const timestamp = `CASE WHEN json_type(payload_json,'$.observedAt') IN ('integer','real')
    THEN json_extract(payload_json,'$.observedAt') END`
  let refusal: SqliteRow | undefined
  let work: SqliteRow | undefined
  const result = () =>
    !refusal || (work && compareRows(work, refusal) > 0)
      ? null
      : typeof refusal.observed_at === 'number'
        ? { observedAt: refusal.observed_at }
        : {}
  const latest = (index: string, predicate: string, columns: string) => {
    const row = scope.db
      .prepare(`SELECT ${POSITION}${columns}
      FROM journal_items INDEXED BY ${index} WHERE ${SCOPE} AND ${TURN} AND ${predicate}
      ORDER BY ${REVERSE_POSITION} LIMIT 1`)
      .get(...scope.prefix, turnItemId)
    return row && scope.examined(row)
  }
  if (hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')) {
    refusal = latest('journal_items_usage_limit_status', REFUSAL, `,${timestamp} AS observed_at`)
    if (!refusal) {
      return null
    }
  }
  const findIndexedWork = () => {
    if (!hasJournalLookupIndex(scope.db, 'journal_items_turn_work_position')) {
      return false
    }
    work = latest('journal_items_turn_work_position', JOURNAL_TURN_WORK_KIND_SQL, '')
    return true
  }
  if (refusal && findIndexedWork()) {
    return result()
  }

  const targetRefusal = `turn_item_id=? AND ${REFUSAL}`
  const targetWork = `turn_item_id=? AND ${JOURNAL_TURN_WORK_KIND_SQL}`
  const projections = `${POSITION}, CASE WHEN ${targetRefusal} THEN 1 ELSE 0 END AS refusal,
    CASE WHEN ${targetRefusal} THEN ${timestamp} END AS observed_at,
    CASE WHEN ${targetWork} THEN 1 ELSE 0 END AS work`
  const probe = (index: string, clause: string, bindings: (number | string)[]) => {
    const rows = scope.db
      .prepare(`SELECT rowid,${projections} FROM journal_items INDEXED BY ${index}
      WHERE ${SCOPE} ${clause}`)
      .all(turnItemId, turnItemId, turnItemId, ...scope.prefix, ...bindings)
    scope.work.rows += rows.length
    return rows
  }
  const fold = (rows: SqliteRow[], findRefusal = true) => {
    for (const row of rows) {
      if (row.work && (!work || compareRows(row, work) > 0)) {
        work = row
      }
      if (findRefusal && row.refusal && (!refusal || compareRows(row, refusal) > 0)) {
        refusal = row
      }
    }
  }

  const turn = probe('journal_items_stop_turn', `AND ${TURN} LIMIT ${PROBE_LIMIT}`, [turnItemId])
  fold(turn, !refusal && turn.length < PROBE_LIMIT)
  if (turn.length < PROBE_LIMIT || (refusal && work && compareRows(work, refusal) > 0)) {
    return result()
  }
  if (!refusal) {
    const statuses = probe('journal_items_kind', `AND kind='status' LIMIT ${PROBE_LIMIT}`, [])
    if (statuses.length < PROBE_LIMIT) {
      fold(statuses)
      if (!refusal || findIndexedWork()) {
        return result()
      }
    }
  }
  const known = refusal
  const suffix = probe(
    'journal_items_visible_position',
    `${known ? `AND (${POSITION})>(?,?,?)` : ''} ORDER BY ${REVERSE_POSITION} LIMIT ${PROBE_LIMIT}`,
    known ? [Number(known.sequence), Number(known.sequence_index), Number(known.ordinal)] : []
  )
  fold(suffix, !known)
  if (suffix.length < PROBE_LIMIT || (known && work && compareRows(work, known) > 0)) {
    return result()
  }
  if (!known) {
    if (refusal) {
      return result()
    }
    if (work && compareRows(work, suffix.at(-1)!) > 0) {
      return null
    }
  }

  // The raw probes overflowed. Page only this turn within the caller's read snapshot.
  let rowid: number | undefined
  while (true) {
    const page = probe(
      'journal_items_stop_turn',
      `AND ${TURN}${rowid === undefined ? '' : ' AND rowid>?'} ORDER BY rowid ASC LIMIT 256`,
      rowid === undefined ? [turnItemId] : [turnItemId, rowid]
    )
    fold(page, !known)
    if (page.length < 256) {
      return result()
    }
    rowid = Number(page.at(-1)!.rowid)
  }
}

/** O(1) indexed lookup for a prior turn's usage-limit status strictly between two journal positions. */
export function readJournalSqlTurnUsageLimitBetween(
  state: JournalSqlStatusContext,
  turnItemId: string,
  after: JournalStatusItem['position'],
  before: JournalStatusItem['position']
): (AgentSessionUsageLimit & { codexModelLimit?: true }) | null {
  const id = earliestUsageLimitItem(
    state.scope,
    turnItemId,
    `AND (${POSITION})>(?,?,?) AND (${POSITION})<(?,?,?)`,
    [
      after.sequence,
      after.sequenceIndex,
      after.ordinal,
      before.sequence,
      before.sequenceIndex,
      before.ordinal
    ]
  )
  return usageLimitOfRow(id === null ? null : state.item(id))
}

/** Unmigrated chats and chats with possible usage-limit or prediction-denied rows at their current epoch. */
export function readJournalSqlUsageLimitChats(
  db: Database.Database,
  sessionIds: readonly string[]
): string[] {
  if (sessionIds.length === 0) {
    return []
  }
  const usageIndexed = hasJournalLookupIndex(db, 'journal_items_usage_limit_status')
  const indexed = hasJournalLookupIndex(db, 'journal_items_prediction_denied_status')
  return db
    .prepare(
      `SELECT wanted.value AS session_id
      FROM json_each(?) AS wanted
      LEFT JOIN journal_chat_state AS c ON c.session_id=wanted.value
      WHERE c.epoch IS NULL
        OR ${
          usageIndexed
            ? ''
            : `EXISTS (
          SELECT 1 FROM journal_items INDEXED BY journal_items_kind
          WHERE session_id=c.session_id AND epoch=c.epoch AND hidden=0 AND kind='status'
          LIMIT 1 OFFSET 64
        ) OR `
        }EXISTS (
          SELECT 1 FROM journal_items INDEXED BY ${usageIndexed ? 'journal_items_usage_limit_status' : 'journal_items_kind'}
          WHERE session_id=c.session_id
            AND epoch=c.epoch
            AND hidden=0
            AND root=1
            AND kind='status'
            AND turn_item_id IS NOT NULL
            AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}
        )
        OR EXISTS (
          SELECT 1 FROM journal_items ${indexed ? 'INDEXED BY journal_items_prediction_denied_status' : ''}
          WHERE session_id=c.session_id
            AND epoch=c.epoch
            AND ${
              indexed
                ? `hidden=0 AND root=1 AND kind='status' AND turn_item_id IS NOT NULL
              AND ${JOURNAL_PREDICTION_DENIED_STATUS_SQL}`
                : "item_id GLOB 'legacy:antigravity:*'"
            }
        )`
    )
    .all(JSON.stringify(sessionIds))
    .map((row) => String(row.session_id))
}

/** Migrated chats whose current epoch still holds an unfinished running root turn.
 *  Returns null when `journal_items_unsettled` is absent so callers fall back to budgeted point reads. */
export function readJournalSqlRunningRootChats(
  db: Database.Database,
  sessionIds: readonly string[]
): string[] | null {
  if (sessionIds.length === 0) {
    return []
  }
  if (
    !hasJournalLookupIndex(db, 'journal_items_unsettled') ||
    !hasJournalTableIndex(db, 'journal_submission_attempts', 'journal_submission_sending')
  ) {
    return null
  }
  return db
    .prepare(
      `SELECT wanted.value AS session_id
      FROM json_each(?) AS wanted
      JOIN journal_chat_state AS c ON c.session_id=wanted.value
      WHERE EXISTS (
        SELECT 1 FROM journal_items INDEXED BY journal_items_unsettled
        WHERE session_id=c.session_id
          AND epoch=c.epoch
          AND hidden=0
          AND (lifecycle_state IN ('running','pending') OR live_work=1)
          AND lifecycle_state='running'
          AND root=1
          AND kind='turn'
      ) OR EXISTS (
        SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_sending
        WHERE session_id=c.session_id AND epoch=c.epoch AND current=1 AND dispatch_state='pending'
          AND length(message_id)=46 AND json_valid(payload_json)
          AND json_extract(payload_json,'$.origin')='host'
          AND json_extract(payload_json,'$.source') IS NULL
          AND json_extract(payload_json,'$.handedOverAt') IS NULL
      )`
    )
    .all(JSON.stringify(sessionIds))
    .map((row) => String(row.session_id))
}
