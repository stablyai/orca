// O(1) indexed SQLite lookups and bounded boundary merging for usage-limit status cuts.
import type Database from '../../sqlite/sync-database'
import { nativeChatUsageLimitOfRow } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { JournalSqlScope } from './journal-sql-scope'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { compareJournalStatusPositions, type JournalStatusItem } from './journal-status-items'
import {
  JOURNAL_PREDICTION_DENIED_STATUS_SQL,
  JOURNAL_TURN_WORK_KIND_SQL,
  JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL
} from './database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from './journal-sql-index-presence'

export type JournalCutRowBudget = { remaining: number }

export const isJournalCutBudgetExhausted = (budget?: JournalCutRowBudget) =>
  budget !== undefined && budget.remaining <= 0

export const consumeJournalCutRow = (budget?: JournalCutRowBudget) =>
  !budget || (budget.remaining > 0 && ((budget.remaining -= 1), true))

function pullNextStatusItem(
  iterator: Iterator<JournalStatusItem>,
  budget: JournalCutRowBudget | undefined
): { kind: 'item'; value: JournalStatusItem } | { kind: 'done' } | { kind: 'bounded' } {
  if (!consumeJournalCutRow(budget)) {
    return { kind: 'bounded' }
  }
  const next = iterator.next()
  return next.done ? { kind: 'done' } : { kind: 'item', value: next.value }
}

/** Merges turn and prompt iterators newest-first while strictly charging every pull to `budget`. */
export function scanJournalRequestBoundary(
  turns: Iterator<JournalStatusItem>,
  users: Iterator<JournalStatusItem>,
  budget: JournalCutRowBudget | undefined,
  skip: (candidate: JournalStatusItem) => boolean
): { kind: 'found'; candidate: JournalStatusItem } | { kind: 'none' } | { kind: 'bounded' } {
  const firstTurn = pullNextStatusItem(turns, budget)
  if (firstTurn.kind === 'bounded') {
    return { kind: 'bounded' }
  }
  const firstUser = pullNextStatusItem(users, budget)
  if (firstUser.kind === 'bounded') {
    return { kind: 'bounded' }
  }
  let turn = firstTurn.kind === 'item' ? firstTurn.value : undefined
  let user = firstUser.kind === 'item' ? firstUser.value : undefined
  while (turn || user) {
    const useTurn =
      turn && (!user || compareJournalStatusPositions(turn.position, user.position) >= 0)
    const candidate: JournalStatusItem = useTurn ? turn! : user!
    if (!skip(candidate)) {
      return { kind: 'found', candidate }
    }
    const next = pullNextStatusItem(useTurn ? turns : users, budget)
    if (next.kind === 'bounded') {
      return { kind: 'bounded' }
    }
    if (useTurn) {
      turn = next.kind === 'item' ? next.value : undefined
    } else {
      user = next.kind === 'item' ? next.value : undefined
    }
  }
  return { kind: 'none' }
}

/** O(1) indexed pending-send check via journal_submission_sending, avoiding full recoverable scans. */
export function hasPendingJournalSubmission(
  state: JournalSqlStatusContext,
  floor: number
): boolean {
  const { scope } = state
  const row = scope.db
    .prepare(`SELECT 1 AS hit FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='pending'
      ${floor ? 'AND COALESCE(accepted_sequence,0)>?' : ''}
    LIMIT 1`)
    .get(...scope.prefix, ...(floor ? [floor] : []))
  if (row) {
    scope.examined(row)
    return true
  }
  return false
}

/** The usage limit a turn's own status rows report, whatever else is pending in the chat. */
export function readJournalSqlTurnUsageLimit(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0
): ReturnType<typeof nativeChatUsageLimitOfRow> | null {
  const { scope } = state
  const index = hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')
    ? 'journal_items_usage_limit_status'
    : 'journal_items_stop_turn'
  const row = scope.db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=? AND turn_item_id IS NOT NULL
      AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}
      ${floor ? 'AND sequence>?' : ''}
    ORDER BY sequence ASC,sequence_index ASC,ordinal ASC LIMIT 1`)
    .get(...scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (typeof row?.item_id !== 'string') {
    return null
  }
  scope.examined(row)
  const displayed = state.displayed(row.item_id)
  return displayed && nativeChatUsageLimitOfRow(displayed)
}

/** The latest refusal for this turn, provided no later work in the same turn superseded it. */
export function readTerminalUsageLimitStatus(
  scope: JournalSqlScope,
  turnItemId: string
): { observedAt?: number } | null {
  const index = hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')
    ? 'journal_items_usage_limit_status'
    : 'journal_items_stop_turn'
  const workIndex = hasJournalLookupIndex(scope.db, 'journal_items_turn_work_position')
    ? 'journal_items_turn_work_position'
    : 'journal_items_visible_position'
  const row = scope.db
    .prepare(`WITH refusal AS (
      SELECT sequence, sequence_index, ordinal, json_extract(payload_json,'$.observedAt') AS observed_at
      FROM journal_items INDEXED BY ${index}
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
        AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1
    )
    SELECT observed_at FROM refusal
    WHERE NOT EXISTS (
      SELECT 1 FROM journal_items AS work INDEXED BY ${workIndex}
      WHERE work.session_id=? AND work.epoch=? AND work.hidden=0 AND work.turn_item_id=?
        AND ${JOURNAL_TURN_WORK_KIND_SQL}
        AND (work.sequence,work.sequence_index,work.ordinal)>(refusal.sequence,refusal.sequence_index,refusal.ordinal)
    )`)
    .get(...scope.prefix, turnItemId, ...scope.prefix, turnItemId)
  if (!row) {
    return null
  }
  scope.examined(row)
  return typeof row.observed_at === 'number' ? { observedAt: row.observed_at } : {}
}

/** O(1) indexed lookup for a prior turn's usage-limit status strictly between two journal positions. */
export function readJournalSqlTurnUsageLimitBetween(
  state: JournalSqlStatusContext,
  turnItemId: string,
  after: JournalStatusItem['position'],
  before: JournalStatusItem['position']
): ReturnType<typeof nativeChatUsageLimitOfRow> | null {
  const { scope } = state
  const index = hasJournalLookupIndex(scope.db, 'journal_items_usage_limit_status')
    ? 'journal_items_usage_limit_status'
    : 'journal_items_stop_turn'
  const row = scope.db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=? AND turn_item_id IS NOT NULL
      AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL}
      AND (sequence,sequence_index,ordinal)>(?,?,?)
      AND (sequence,sequence_index,ordinal)<(?,?,?)
    ORDER BY sequence ASC,sequence_index ASC,ordinal ASC LIMIT 1`)
    .get(
      ...scope.prefix,
      turnItemId,
      after.sequence,
      after.sequenceIndex,
      after.ordinal,
      before.sequence,
      before.sequenceIndex,
      before.ordinal
    )
  if (typeof row?.item_id !== 'string') {
    return null
  }
  scope.examined(row)
  const item = state.item(row.item_id)
  return item ? nativeChatUsageLimitOfRow(item) : null
}

/** True when a turn has a marked Antigravity prediction permission-denied status row. */
export function readJournalSqlTurnPredictionDenied(
  state: JournalSqlStatusContext,
  turnItemId: string,
  floor = 0
): boolean {
  const { scope } = state
  const index = hasJournalLookupIndex(scope.db, 'journal_items_prediction_denied_status')
    ? 'journal_items_prediction_denied_status'
    : 'journal_items_stop_turn'
  const row = scope.db
    .prepare(`SELECT 1 AS hit FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=? AND turn_item_id IS NOT NULL
      AND ${JOURNAL_PREDICTION_DENIED_STATUS_SQL}
      ${floor ? 'AND sequence>?' : ''}
    LIMIT 1`)
    .get(...scope.prefix, turnItemId, ...(floor ? [floor] : []))
  if (row) {
    scope.examined(row)
    return true
  }
  return false
}

/** O(1) primary-key lookup of a non-hidden root turn's journal position. */
export function readJournalSqlRootTurnPosition(
  state: JournalSqlStatusContext,
  turnItemId: string
): JournalStatusItem['position'] | null {
  const row = state.scope.db
    .prepare(
      `SELECT sequence, sequence_index, ordinal FROM journal_items
      WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND root=1 AND kind='turn'`
    )
    .get(...state.scope.prefix, turnItemId)
  if (!row) {
    return null
  }
  state.scope.examined(row)
  return {
    sequence: Number(row.sequence),
    sequenceIndex: Number(row.sequence_index),
    ordinal: Number(row.ordinal)
  }
}

/** Unmigrated chats or migrated chats with a usage-limit or prediction-denied status row at their current epoch.
 *  Returns null when the usage index is not yet built so callers fall back to budgeted point reads. */
export function readJournalSqlUsageLimitChats(
  db: Database.Database,
  sessionIds: readonly string[]
): string[] | null {
  if (sessionIds.length === 0) {
    return []
  }
  if (!hasJournalLookupIndex(db, 'journal_items_usage_limit_status')) {
    return null
  }
  const indexed = hasJournalLookupIndex(db, 'journal_items_prediction_denied_status')
  return db
    .prepare(
      `SELECT wanted.value AS session_id
      FROM json_each(?) AS wanted
      LEFT JOIN journal_chat_state AS c ON c.session_id=wanted.value
      WHERE c.epoch IS NULL
        OR EXISTS (
          SELECT 1 FROM journal_items INDEXED BY journal_items_usage_limit_status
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
  if (!hasJournalLookupIndex(db, 'journal_items_unsettled')) {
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
      )`
    )
    .all(JSON.stringify(sessionIds))
    .map((row) => String(row.session_id))
}
