import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import { sendHeads, type Send } from '../operation-window/journal-operation-window-sends'
import {
  OPENER_TURN_ROW_SQL,
  QUEUE_CARD_CONSUMED_AS_SQL,
  SEND_QUEUED_CARD_SQL,
  SETTLED_SEND_STATE_SQL
} from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex, hasJournalTableIndex } from '../database/journal-sql-index-presence'
import { readJournalDomainSourceItems } from '../items/journal-domain-source-items'
import type { JournalSqlScope } from './journal-sql-scope'
import { JOURNAL_ENDED_TURN_COUNTS } from '../database/journal-ended-turn-counts'

/** The oldest or newest root prompt (a user message that is not a command). */
export function readJournalDomainPromptItem(
  scope: JournalSqlScope,
  end: 'first' | 'last'
): AgentJournalRenderItem | null {
  const order = end === 'first' ? 'ASC' : 'DESC'
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_status_prompt
    WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
    ORDER BY sequence ${order},sequence_index ${order},ordinal ${order} LIMIT 1`)
    .get(...scope.prefix)
  return row ? scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json) : null
}

/** The rows that mention an automation run (messages carrying it, its not-started cards), and the
 *  source items of the current sends whose saved body or card could carry it. */
export function readJournalDomainRunMentions(
  scope: JournalSqlScope,
  runId: string
): { items: AgentJournalRenderItem[]; sent: AgentJournalRenderItem[] } {
  const items = scope.db
    .prepare(`SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0
    AND ((kind='message' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.automationRun.runId') END)=?)
      OR (kind='automation-run-not-started' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.run.runId') END)=?))
    ORDER BY sequence,sequence_index,ordinal`)
    .all(...scope.prefix, runId, runId)
    .map((row) => scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json))
  const ids = scope.db
    .prepare(`SELECT message_id FROM journal_submission_attempts send
    WHERE session_id=? AND epoch=? AND current=1 AND (
      EXISTS(SELECT 1 FROM journal_submission_attempts attempt WHERE attempt.session_id=send.session_id
        AND attempt.epoch=send.epoch AND attempt.message_id=send.message_id
        AND (CASE WHEN json_valid(attempt.admission_body_json) THEN json_extract(attempt.admission_body_json,'$.automationRun.runId') END)=?)
      OR EXISTS(SELECT 1 FROM journal_queue_cards card WHERE card.session_id=send.session_id
        AND card.epoch=send.epoch AND card.message_id=send.message_id
        AND (CASE WHEN json_valid(card.payload_json) THEN json_extract(card.payload_json,'$.body.automationRun.runId') END)=?))
    ORDER BY ordinal`)
    .all(...scope.prefix, runId, runId)
    .map((row) => String(scope.examined(row).message_id))
  const sent: AgentJournalRenderItem[] = []
  for (let offset = 0; offset < ids.length; offset += 128) {
    sent.push(...readJournalDomainSourceItems(scope, ids.slice(offset, offset + 128)))
  }
  return { items, sent }
}

/** Whether any turn row is running, has no end, or ended at or after `openedAt` (any turn when null). */
export function readJournalDomainTurnRanSince(
  scope: JournalSqlScope,
  openedAt: number | null
): boolean {
  return (
    scope.db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
      AND (? IS NULL OR lifecycle_state IS 'running' OR turn_completed_at IS NULL OR turn_completed_at>=?)
      LIMIT 1`)
      .get(...scope.prefix, openedAt, openedAt) !== undefined
  )
}

/** When the agent was handed (else submitted) its newest accepted send admitted as a person's
 *  (`admitted_personal`: user-sourced, or a client send with no source); null when none. */
export function readJournalDomainLatestPersonAcceptedAt(scope: JournalSqlScope): number | null {
  const row = scope.db
    .prepare(`SELECT COALESCE(CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json,'$.handedOverAt') END, submitted_at) AS sent_at
    FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND admitted_personal=1
    ORDER BY accepted_sequence DESC LIMIT 1`)
    .get(...scope.prefix)
  return row ? Number(row.sent_at) : null
}

/** How many of the chat's turns have ended (not clears, not the running one); a turn several marker
 *  rows carry (its turn row and a legacy status of it) counts once. One row from the counts the
 *  journal's writes keep; a file opened read-only without them is counted. */
export function readJournalDomainEndedTurnCount(scope: JournalSqlScope): number {
  if (!hasEndedTurnCounts(scope)) {
    const row = scope.db
      .prepare(`SELECT COUNT(DISTINCT turn_id) AS count FROM journal_items INDEXED BY journal_items_turn_marker
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND context_clear=0
      AND lifecycle_state IS NOT 'running'`)
      .get(...scope.prefix)
    return Number(row?.count ?? 0)
  }
  const row = scope.db
    .prepare(`SELECT count FROM ${JOURNAL_ENDED_TURN_COUNTS} WHERE session_id=? AND epoch=?`)
    .get(...scope.prefix)
  return Number(row?.count ?? 0)
}

// Once a connection sees the counts they stay: nothing drops them.
const connectionsWithCounts = new WeakSet<object>()

function hasEndedTurnCounts(scope: JournalSqlScope): boolean {
  if (connectionsWithCounts.has(scope.db)) {
    return true
  }
  const found =
    scope.db
      .prepare(`SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?`)
      .get(JOURNAL_ENDED_TURN_COUNTS) !== undefined
  if (found) {
    connectionsWithCounts.add(scope.db)
  }
  return found
}

/** The newest accepted send whose provider id is this row id, or whose opener row it is; a null id
 *  matches a send with no provider id, as an equality over its fields does. */
export function readJournalDomainAcceptedSendOfRow(
  scope: JournalSqlScope,
  itemId: string | null
): AgentJournalSubmission | null {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted'
    AND (provider_item_id IS ? OR item_id IS ?) ORDER BY ordinal DESC LIMIT 1`)
    .get(...scope.prefix, itemId, itemId)
  return row ? scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json) : null
}

/** Whether a current send carries this id as its own or as the queued card it took. */
export function readJournalDomainOperationSent(
  scope: JournalSqlScope,
  operationId: string
): boolean {
  return (
    scope.db
      .prepare(`SELECT 1 FROM journal_submission_attempts
      WHERE session_id=? AND epoch=? AND current=1 AND message_id=?
      UNION ALL SELECT 1 FROM journal_submission_attempts
      WHERE session_id=? AND epoch=? AND current=1 AND ${SEND_QUEUED_CARD_SQL}=? LIMIT 1`)
      .get(...scope.prefix, operationId, ...scope.prefix, operationId) !== undefined
  )
}

/** Earliest visible sequence of any accepted or rejected send in `operationIds` strictly before
 *  `beforeSequence` (and above the latest `/clear` floor), found by index without scanning the
 *  conversation or walking shared-card attribution families. */
export function readJournalDomainEarliestAcceptedOperationSequence(
  scope: JournalSqlScope,
  operationIds: readonly string[],
  beforeSequence: number,
  epoch?: string
): number | null {
  if (operationIds.length === 0 || beforeSequence <= 1) {
    return null
  }
  if (epoch !== undefined && journalDomainContextHead(scope.db, scope).epoch !== epoch) {
    return null
  }
  const floor = Number(
    scope.db
      .prepare(`SELECT MAX(sequence) AS sequence FROM journal_items
        INDEXED BY journal_items_context_clear WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1`)
      .get(...scope.prefix)?.sequence ?? 0
  )
  if (beforeSequence <= floor + 1) {
    return null
  }
  const uniqueIds = [...new Set(operationIds)]
  const directIds = new Set<string>(uniqueIds)
  const queueCardIndex = hasJournalTableIndex(
    scope.db,
    'journal_queue_cards',
    'journal_queue_consumed_as'
  )
    ? 'INDEXED BY journal_queue_consumed_as'
    : ''
  for (const row of scope.db
    .prepare(
      `SELECT ${QUEUE_CARD_CONSUMED_AS_SQL} AS consumed_as FROM journal_queue_cards
      ${queueCardIndex}
      WHERE session_id=? AND epoch=? AND message_id IN (SELECT value FROM json_each(?))
      AND ${QUEUE_CARD_CONSUMED_AS_SQL} IS NOT NULL`
    )
    .all(...scope.prefix, JSON.stringify(uniqueIds))) {
    const consumedAs = scope.examined(row).consumed_as
    if (typeof consumedAs === 'string' && consumedAs.length > 0) {
      directIds.add(consumedAs)
    }
  }
  const byMessageId = new Map<string, Send>()
  const matchedIds = new Set<string>()
  for (const send of sendHeads(
    scope,
    `AND ${SETTLED_SEND_STATE_SQL} AND message_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify([...directIds])],
    'journal_submission_head'
  )) {
    byMessageId.set(send.messageId, send)
    matchedIds.add(send.messageId)
    if (send.queuedMessageId) {
      matchedIds.add(send.queuedMessageId)
    }
  }
  const settledQueuedCardIndex = hasJournalTableIndex(
    scope.db,
    'journal_submission_attempts',
    'journal_submission_queued_card_settled'
  )
    ? 'journal_submission_queued_card_settled'
    : 'journal_submission_queued_card'
  for (const operationId of uniqueIds) {
    if (matchedIds.has(operationId)) {
      continue
    }
    for (const send of sendHeads(
      scope,
      `AND ${SETTLED_SEND_STATE_SQL} AND ${SEND_QUEUED_CARD_SQL}=?`,
      [operationId],
      settledQueuedCardIndex,
      1
    )) {
      byMessageId.set(send.messageId, send)
    }
  }
  let earliest: number | null = null
  const note = (sequence: number): void => {
    if (
      sequence > floor &&
      sequence < beforeSequence &&
      (earliest === null || sequence < earliest)
    ) {
      earliest = sequence
    }
  }
  const openerIndex = hasJournalLookupIndex(scope.db, 'journal_items_opener_sequence')
    ? 'journal_items_opener_sequence'
    : 'journal_items_opener'
  const openerStmt = scope.db.prepare(`SELECT sequence FROM journal_items INDEXED BY ${openerIndex}
    WHERE session_id=? AND epoch=? AND opener_item_id=? AND opener_item_id IS NOT NULL AND ${OPENER_TURN_ROW_SQL}
    AND sequence>? AND sequence<?
    ORDER BY sequence ASC LIMIT 1`)
  const probedKeys = new Set<string>()
  for (const send of byMessageId.values()) {
    for (const position of send.positions) {
      note(position)
    }
    if (
      send.dispatchState === 'rejected' &&
      send.submittedSequence !== null &&
      send.submittedSequence >= floor &&
      send.submittedSequence < beforeSequence
    ) {
      note(Math.max(send.submittedSequence, floor + 1))
    }
    if (earliest === floor + 1) {
      return earliest
    }
    if (send.dispatchState !== 'accepted') {
      continue
    }
    const upper = earliest ?? beforeSequence
    const keys = [
      agentJournalSubmissionKey(send.messageId),
      ...(send.providerItemId ? [send.providerItemId] : [])
    ]
    for (const key of keys) {
      if (probedKeys.has(key)) {
        continue
      }
      probedKeys.add(key)
      const row = openerStmt.get(...scope.prefix, key, floor, upper)
      if (row && row.sequence !== null && row.sequence !== undefined) {
        note(Number(scope.examined(row).sequence))
        if (earliest === floor + 1) {
          return earliest
        }
      }
    }
  }
  return earliest
}

/** Each current send's message id and saved body fingerprint, in send order. */
export function readJournalDomainSendFingerprints(
  scope: JournalSqlScope
): { clientMessageId: string; fingerprint: string }[] {
  return scope.db
    .prepare(`SELECT message_id,fingerprint FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal`)
    .all(...scope.prefix)
    .map((row) => ({
      clientMessageId: String(scope.examined(row).message_id),
      fingerprint: String(row.fingerprint)
    }))
}

export function readJournalDomainTurnContinuation(
  scope: JournalSqlScope,
  turnItemIds: readonly string[]
): AgentJournalSubmission | null {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1
    AND json_extract(payload_json,'$.continuesTurnItemId') IN (SELECT value FROM json_each(?))
    ORDER BY ordinal DESC LIMIT 1`)
    .get(...scope.prefix, JSON.stringify(turnItemIds))
  return row ? scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json) : null
}
