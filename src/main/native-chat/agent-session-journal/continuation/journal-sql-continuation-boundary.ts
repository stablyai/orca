import type { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem
} from '../status/journal-status-items'
import { JOURNAL_PREDICTION_DENIED_STATUS_SQL } from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'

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
