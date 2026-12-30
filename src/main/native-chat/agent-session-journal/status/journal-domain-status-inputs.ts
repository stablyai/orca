import {
  PERSONAL_QUEUE_CARD_SQL,
  QUEUE_SENT_TIME_SQL,
  SEND_QUEUED_CARD_SQL
} from '../database/journal-submission-window-indexes'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'

const PAGE = 128
type StatusInput = { input: AgentJournalSubmission; ordinal: number }

export function journalDomainSubmission(scope: JournalSqlScope, id: string, only?: 'personal') {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND message_id=? AND current=1 ${only === 'personal' ? 'AND admitted_personal=1' : ''}`)
    .get(...scope.prefix, id)
  return row ? scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json) : undefined
}

export function journalDomainInputForItem(scope: JournalSqlScope, itemId: string) {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND item_id=? AND current=1`)
    .get(...scope.prefix, itemId)
  return row ? scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json) : undefined
}

export function journalDomainInputOrdinal(scope: JournalSqlScope, id: string): number {
  const row = scope.db
    .prepare(`SELECT ordinal FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
    .get(...scope.prefix, id)
  return row ? Number(scope.examined(row).ordinal) : Infinity
}

/** The original ordinal allocator counts admissions, including retained prior attempts. */
export function journalDomainInputCount(scope: JournalSqlScope): number {
  const row = scope.db
    .prepare(`SELECT COALESCE(MAX(ordinal),-1)+1 AS count
    FROM journal_submission_attempts WHERE session_id=? AND epoch=?`)
    .get(...scope.prefix)!
  return Number(scope.examined(row).count)
}

export function journalDomainLatestSteer(scope: JournalSqlScope, turnItemId: string) {
  const row = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
    ORDER BY accepted_sequence DESC,ordinal DESC LIMIT 1`)
    .get(...scope.prefix, turnItemId)
  return row ? scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json) : undefined
}

export function journalDomainLatestSteerId(scope: JournalSqlScope, turnItemId: string) {
  const row = scope.db
    .prepare(`SELECT message_id FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
    ORDER BY accepted_sequence DESC,ordinal DESC LIMIT 1`)
    .get(...scope.prefix, turnItemId)
  return row ? String(scope.examined(row).message_id) : undefined
}

/** Recovery is a requested population, never a walk through settled submission payloads. */
export function* journalDomainRecoverableSubmissions(scope: JournalSqlScope) {
  for (const { input } of recoverableInputs(scope)) {
    yield input
  }
}

function* recoverableInputs(scope: JournalSqlScope): Generator<StatusInput> {
  let ordinal = -1
  let id = ''
  for (;;) {
    const rows = scope.db
      .prepare(`SELECT message_id,ordinal FROM journal_submission_attempts
      INDEXED BY journal_submission_recovery WHERE session_id=+? AND epoch=+? AND current=1
      AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
      AND (ordinal,message_id)>(?,?) ORDER BY ordinal,message_id LIMIT +?`)
      .all(...scope.prefix, ordinal, id, PAGE)
    for (const row of rows) {
      scope.examined(row)
      const submission = journalDomainSubmission(scope, String(row.message_id))
      if (submission) {
        yield { input: submission, ordinal: Number(row.ordinal) }
      }
    }
    const last = rows.at(-1)
    if (rows.length < PAGE || !last) {
      return
    }
    ordinal = Number(last.ordinal)
    id = String(last.message_id)
  }
}

// Some development journals lack these partial indexes, including on read-only connections.
function prepareStatusRead(scope: JournalSqlScope, sql: string) {
  try {
    return scope.db.prepare(sql)
  } catch (error) {
    if (!String(error).includes('no such index: journal_submission_')) {
      throw error
    }
    return scope.db.prepare(sql.replace(/INDEXED BY journal_submission_\w+/g, ''))
  }
}

/** The payload index supplies only a lower bound. Walk back in admission order to the
 * last matching attempt or any accepted send, even when the clock has moved backwards. */
export function journalDomainPreviousRefusal(
  scope: JournalSqlScope,
  fingerprint: string,
  ordinal: number
) {
  if (!Number.isFinite(ordinal)) {
    return null
  }
  const row = prepareStatusRead(
    scope,
    `SELECT item_id,dispatch_state,payload_json FROM journal_submission_attempts
     INDEXED BY journal_submission_ordinal
     WHERE session_id=+? AND epoch=+? AND current=1 AND ordinal<?
       AND ordinal>=(
         SELECT ordinal FROM journal_submission_attempts INDEXED BY journal_submission_echo
         WHERE session_id=+? AND epoch=+? AND current=1 AND fingerprint=? AND ordinal<?
         ORDER BY submitted_at DESC,ordinal DESC LIMIT 1
       )
       AND (fingerprint=? OR dispatch_state='accepted')
     ORDER BY ordinal DESC LIMIT 1`
  ).get(...scope.prefix, ordinal, ...scope.prefix, fingerprint, ordinal, fingerprint)
  if (!row || scope.examined(row).dispatch_state !== 'rejected') {
    return null
  }
  return {
    itemId: String(row.item_id),
    input: scope.decode<AgentJournalSubmission>(row.payload_json)
  }
}

/** Only pending status obligations and the two winning settled seeds feed the pure policy. */
export function journalDomainStatusInputs(scope: JournalSqlScope) {
  const entries = new Map<string, StatusInput>()
  for (const candidate of recoverableInputs(scope)) {
    const { input } = candidate
    if (
      input.dispatchState === 'pending' ||
      input.reason !== 'host_restarted_before_acknowledgement'
    ) {
      entries.set(input.clientMessageId, candidate)
    }
  }
  const add = (row: ReturnType<ReturnType<typeof scope.db.prepare>['get']>) => {
    if (!row) {
      return
    }
    const input = scope.decode<AgentJournalSubmission>(scope.examined(row).payload_json)
    entries.set(input.clientMessageId, { input, ordinal: Number(row.ordinal) })
  }
  add(
    prepareStatusRead(
      scope,
      `SELECT payload_json,ordinal FROM journal_submission_attempts
    INDEXED BY journal_submission_status_accepted
    WHERE session_id=+? AND epoch=+? AND current=1 AND dispatch_state='accepted'
    ORDER BY submitted_at DESC,ordinal DESC,message_id DESC LIMIT 1`
    ).get(...scope.prefix)
  )
  add(
    scope.db
      .prepare(`SELECT payload_json,ordinal FROM journal_submission_attempts
    WHERE session_id=+? AND epoch=+? AND current=1 AND request_failure=1
    ORDER BY accepted_sequence DESC,ordinal DESC,message_id DESC LIMIT 1`)
      .get(...scope.prefix)
  )
  return [...entries.values()].sort(
    (a, b) => a.input.submittedAt - b.input.submittedAt || a.ordinal - b.ordinal
  )
}

const CARD_SENT_AT_SQL = `CASE WHEN json_valid(card.payload_json) THEN json_extract(card.payload_json,'$.sentAt') END`
// A send handed over from the queue counts from when the person queued it.
const SEND_SENT_AT_SQL = `COALESCE((SELECT ${CARD_SENT_AT_SQL} FROM journal_queue_cards card
  WHERE card.session_id=send.session_id AND card.epoch=send.epoch
  AND card.message_id=(CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.queuedMessageId') END)),
  send.submitted_at)`

type PersonSend = {
  epoch: string
  queueRevision: number
  submissionsRevision: number
  queuedAt: number | undefined
  sentAt: number | undefined
}

const recentSends = new WeakMap<JournalSqlScope['db'], BoundedMap<string, PersonSend>>()

/** Only committed point reads share a result. Streamed output changes neither revision. */
export function readJournalDomainPersonSentAt(
  scope: JournalSqlScope,
  queueRevision?: number,
  submissionsRevision?: number
): number | undefined {
  if (queueRevision === undefined || submissionsRevision === undefined) {
    return queryPersonSentAt(scope).sentAt
  }
  const { db, sessionId, epoch } = scope
  let cache = recentSends.get(db)
  const previous = cache?.get(sessionId)
  if (
    previous?.epoch === epoch &&
    previous.queueRevision === queueRevision &&
    previous.submissionsRevision === submissionsRevision
  ) {
    return previous.sentAt
  }
  const queued =
    previous?.epoch === epoch && previous.queueRevision === queueRevision ? previous : undefined
  const { sentAt, queuedAt } = queryPersonSentAt(scope, queued)
  if (!cache) {
    cache = new BoundedMap({ maxEntries: 256 })
    recentSends.set(db, cache)
  }
  cache.set(sessionId, { epoch, queueRevision, submissionsRevision, queuedAt, sentAt })
  return sentAt
}

const indexedReaders = new WeakSet<JournalSqlScope['db']>()

// Until the idle upgrade finishes, avoid a correlated scan of submissions for every queue card.
function hasPersonSendIndexes({ db }: JournalSqlScope): boolean {
  if (indexedReaders.has(db)) {
    return true
  }
  const row = db
    .prepare(`SELECT count(*) AS found FROM sqlite_master WHERE type='index'
    AND name IN ('journal_submission_person_card','journal_submission_person_time','journal_queue_sent_time')`)
    .get()
  if (Number(row?.found) !== 3) {
    return false
  }
  indexedReaders.add(db)
  return true
}

/** When a person last sent a message, delivered or still waiting; undefined when none did. */
function queryPersonSentAt(scope: JournalSqlScope, cachedQueue?: PersonSend) {
  // A populated upgrade may still be waiting for the idle index build. Read its queue once per revision.
  const queue = cachedQueue
    ? '?'
    : `(SELECT MAX(${CARD_SENT_AT_SQL})
        FROM journal_queue_cards card
        WHERE session_id=? AND epoch=? AND ${PERSONAL_QUEUE_CARD_SQL})`
  // Start with the newest submission's actual send time. Only later cards or direct sends can win.
  const indexed = hasPersonSendIndexes(scope)
  const accepted = indexed
    ? `WITH newest AS (
      SELECT ${SEND_SENT_AT_SQL} AS sent_at
      FROM journal_submission_attempts send INDEXED BY journal_submission_person_time
      WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND admitted_personal=1
      ORDER BY submitted_at DESC LIMIT 1
    ), accepted_card AS (
      SELECT ${QUEUE_SENT_TIME_SQL} AS sent_at FROM journal_queue_cards card INDEXED BY journal_queue_sent_time
      WHERE session_id=? AND epoch=? AND ${QUEUE_SENT_TIME_SQL} IS NOT NULL
        AND ${QUEUE_SENT_TIME_SQL}>(SELECT sent_at FROM newest)
        AND EXISTS (
          SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_person_card
          WHERE session_id=card.session_id AND epoch=card.epoch
          AND dispatch_state='accepted' AND admitted_personal=1
          AND ${SEND_QUEUED_CARD_SQL} IS NOT NULL AND ${SEND_QUEUED_CARD_SQL}=+card.message_id
        )
      ORDER BY ${QUEUE_SENT_TIME_SQL} DESC
      -- No personal handoffs means zero card reads, even in an agent-only queue.
      LIMIT EXISTS (
          SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_person_card
          WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND admitted_personal=1
          AND ${SEND_QUEUED_CARD_SQL} IS NOT NULL
        )
    ), latest AS (
      SELECT sent_at FROM newest UNION ALL SELECT sent_at FROM accepted_card
    ), direct AS (
      SELECT submitted_at AS sent_at FROM journal_submission_attempts send INDEXED BY journal_submission_person_time
      WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND admitted_personal=1
        AND submitted_at>(SELECT MAX(sent_at) FROM latest)
        AND NOT EXISTS (
          SELECT 1 FROM journal_queue_cards card
          WHERE card.session_id=send.session_id AND card.epoch=send.epoch
          AND card.message_id=(CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.queuedMessageId') END)
          AND ${CARD_SENT_AT_SQL} IS NOT NULL
        )
      ORDER BY submitted_at DESC LIMIT 1
    )
    SELECT sent_at FROM latest
    UNION ALL SELECT sent_at FROM direct`
    : `SELECT ${SEND_SENT_AT_SQL} AS sent_at
        FROM journal_submission_attempts send INDEXED BY journal_submission_person_acceptance
        WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND admitted_personal=1`
  const row = prepareStatusRead(
    scope,
    `SELECT ${queue} AS queued_at, MAX(sent_at) AS sent_at FROM (
      SELECT sent_at FROM (${accepted})
      UNION ALL
      SELECT ${SEND_SENT_AT_SQL}
        FROM journal_submission_attempts send INDEXED BY journal_submission_unsettled
        WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state IN ('pending','unknown')
        AND admitted_personal=1) AS sends`
  ).get(
    ...(cachedQueue ? [cachedQueue.queuedAt ?? null] : scope.prefix),
    ...(indexed ? [...scope.prefix, ...scope.prefix, ...scope.prefix] : []),
    ...scope.prefix,
    ...scope.prefix
  )
  const queuedAt = row?.queued_at == null ? undefined : Number(row.queued_at)
  const submittedAt = row?.sent_at == null ? undefined : Number(row.sent_at)
  const sentAt =
    queuedAt === undefined
      ? submittedAt
      : submittedAt === undefined
        ? queuedAt
        : Math.max(queuedAt, submittedAt)
  return { queuedAt, sentAt }
}

/** Non-refused positions break a same-position tie by message identity, as the input owner does. */
export function journalDomainStatusInputAfter(scope: JournalSqlScope, sequence: number) {
  let after: [number, number] | undefined
  let winner: { id: string; sequence: number; ordinal: number } | undefined
  for (;;) {
    const rows = prepareStatusRead(
      scope,
      `SELECT message_id,accepted_sequence,ordinal FROM journal_submission_attempts
      INDEXED BY journal_submission_non_refused
      WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state<>'rejected'
      AND accepted_sequence IS NOT NULL AND accepted_sequence>?
      ${after ? 'AND (accepted_sequence,ordinal)>(?,?)' : ''}
      ORDER BY accepted_sequence,ordinal LIMIT ?`
    ).all(...scope.prefix, sequence, ...(after ?? []), PAGE)
    for (const row of rows) {
      scope.examined(row)
      const position = Number(row.accepted_sequence)
      if (winner && position !== winner.sequence) {
        break
      }
      const id = String(row.message_id)
      if (!winner || id.localeCompare(winner.id) < 0) {
        winner = { id, sequence: position, ordinal: Number(row.ordinal) }
      }
    }
    const last = rows.at(-1)
    if (rows.length < PAGE || !last || Number(last.accepted_sequence) !== winner?.sequence) {
      break
    }
    after = [Number(last.accepted_sequence), Number(last.ordinal)]
  }
  const input = winner && journalDomainSubmission(scope, winner.id)
  return input ? { input, ordinal: winner!.ordinal } : undefined
}
