// O(1) indexed SQLite lookups and bounded boundary merging for usage-limit status cuts.
import type Database from '../../sqlite/sync-database'
import { nativeChatUsageLimitOfRow } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { commandTurnsByBody } from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { isStructuredAgentSessionNonRequestRow } from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { agentJournalSubmissionReturnedToCard } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { usageLimitContinueTag } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { compareJournalStatusPositions, type JournalStatusItem } from './journal-status-items'
import { JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL } from './database/journal-submission-window-indexes'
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

/** Unmigrated chats or migrated chats with a usage-limit status row at their current epoch.
 *  Returns null when the partial index is not yet built so callers fall back to budgeted point reads. */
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
        )`
    )
    .all(JSON.stringify(sessionIds))
    .map((row) => String(row.session_id))
}

/** A refused send its queued card took back is not a request; only user rows need the lookup. */
export function returnedToCard(
  state: JournalSqlStatusContext,
  item: JournalStatusItem['item']
): boolean {
  if (item.body.kind !== 'message' || item.body.role !== 'user') {
    return false
  }
  const send = state.inputForItem(item.itemId)
  return send !== undefined && agentJournalSubmissionReturnedToCard(send)
}

/** The turn whose usage-limit cut `turnId`'s automatic opener continued: one step of that walk. */
export function readJournalSqlUsageLimitContinuedTurn(
  state: JournalSqlStatusContext,
  turnId: string
): string | null {
  const current = state.displayed(turnId)
  const row = state.scope.db
    .prepare(`SELECT sequence,sequence_index,ordinal FROM journal_items
      WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(...state.scope.prefix, turnId)
  if (!current || !row) {
    return null
  }
  state.scope.examined(row)
  const position = {
    sequence: Number(row.sequence),
    sequenceIndex: Number(row.sequence_index),
    ordinal: Number(row.ordinal)
  }
  const commands = commandTurnsByBody((id) => state.displayed(id)?.body ?? null)
  const step = usageLimitChainStep(state, current, position, Infinity, commands)
  return step && step !== 'bounded' ? step.previous.item.itemId : null
}

export function usageLimitChainStep(
  state: JournalSqlStatusContext,
  current: AgentJournalRenderItem,
  currentPosition: JournalStatusItem['position'],
  inputBound: number,
  commands: ReturnType<typeof commandTurnsByBody>,
  budget?: JournalCutRowBudget
): 'bounded' | { previous: JournalStatusItem; ordinal: number } | null {
  const userItemId = readAgentJournalTurn(current.body)?.userItemId
  if (!userItemId) {
    return null
  }
  const alias = state.scope.db
    .prepare(`SELECT item_id FROM journal_item_aliases
    WHERE session_id=? AND epoch=? AND provider_item_id=?`)
    .get(...state.scope.prefix, userItemId)
  const input = state.inputForItem(alias ? String(state.scope.examined(alias).item_id) : userItemId)
  const ordinal = input ? state.inputOrdinal(input.clientMessageId) : Infinity
  const tag =
    input?.origin === 'host'
      ? /^\d{13}-([0-9a-f]{16})[0-9a-f]{16}$/.exec(input.clientMessageId)?.[1]
      : undefined
  if (!input || !tag || ordinal >= inputBound) {
    return null
  }
  const openerKeys = new Set([userItemId, agentJournalSubmissionKey(input.clientMessageId)])
  const maxRows = budget?.remaining
  const prevScan = scanJournalRequestBoundary(
    state
      .select({
        kind: 'turns',
        root: true,
        beforePosition: currentPosition,
        ...(maxRows !== undefined ? { maxRows } : {})
      })
      [Symbol.iterator](),
    state
      .select({
        kind: 'users',
        before: currentPosition,
        ...(maxRows !== undefined ? { maxRows } : {})
      })
      [Symbol.iterator](),
    budget,
    (candidate) =>
      openerKeys.has(candidate.item.itemId) ||
      isStructuredAgentSessionNonRequestRow(candidate.item, commands) ||
      returnedToCard(state, candidate.item)
  )
  if (prevScan.kind === 'bounded') {
    return 'bounded'
  }
  if (prevScan.kind !== 'found' || !readAgentJournalTurn(prevScan.candidate.item.body)) {
    return null
  }
  const previous = prevScan.candidate
  if (!consumeJournalCutRow(budget)) {
    return 'bounded'
  }
  const limit = readJournalSqlTurnUsageLimitBetween(
    state,
    previous.item.itemId,
    previous.position,
    currentPosition
  )
  if (!limit) {
    return null
  }
  const reset =
    limit.resetsAt ??
    (input.usageLimitContinuation?.resetFromSwitch === true &&
    input.usageLimitContinuation.turnItemId === previous.item.itemId
      ? input.usageLimitContinuation.resetsAt
      : undefined)
  if (
    reset === undefined ||
    usageLimitContinueTag({ turnItemId: previous.item.itemId, resetsAt: reset }) !== tag
  ) {
    return null
  }
  return { previous, ordinal }
}
