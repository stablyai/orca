import type Database from '../../../sqlite/sync-database'
import {
  JOURNAL_CONNECTOR_REPLY_OUTCOMES,
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorReplyPresentations,
  type JournalConnectorReplyRow
} from '../../../../shared/agent-session/journal/journal-connector-reply'
import type { SlackAnswerPresentation } from '../../../../shared/connectors/slack-answer-presentation'
import { journalSlackAnswerPresentation } from './journal-slack-answer-presentation'

// The reply outbox's reads (design item 125 §3), on the journal's reader workers.

const REPLY_COLUMNS = `account,delivery_id,source,external_id,session_id,epoch,message_id,queued,
  outcome,answer_delivery_id,turn_item_id,failure_json,links_json,took_ms,turn_started_at,filled_at,cut_turn_id,
  cut_kind,claim_message_id,tools_ran,empty_retried`

/** Rows not yet accepted: unfilled, or filled and unsent; one session's, or every one. */
export function readJournalConnectorReplies(
  db: Database.Database,
  sessionId?: string
): JournalConnectorReplyRow[] {
  const rows =
    sessionId === undefined
      ? db
          .prepare(
            `SELECT ${REPLY_COLUMNS},prose,quiet_rule FROM journal_connector_replies WHERE sent_at IS NULL`
          )
          .all()
      : db
          .prepare(
            `SELECT ${REPLY_COLUMNS},prose,quiet_rule FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL`
          )
          .all(sessionId)
  return rows.map(replyRowOf)
}

/** Whether a turn's answer to one conversation may still be unsent: one indexed probe. A row with
 *  no turn yet (not filled, or filled by recovery, which can't name it) may be that answer. */
export function hasUnsentJournalConnectorReply(
  db: Database.Database,
  sessionId: string,
  conversation: { source: string; externalId: string },
  turnStartedAt: number
): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL
          AND source=? AND external_id=? AND (turn_started_at=? OR turn_started_at IS NULL) LIMIT 1`
      )
      .get(sessionId, conversation.source, conversation.externalId, turnStartedAt) !== undefined
  )
}

/** One page of an account's filled, unsent rows after a delivery id, in key order: what the outbox
 *  sends. Paged so a backlog never outgrows one reader reply. A prose over the cap (kept whole by
 *  an older build) comes cut to one character past it, so the sender still sees it as too long and
 *  cuts it the rest of the way, with its note. */
export function readOwedJournalConnectorReplies(
  db: Database.Database,
  account: string,
  after: string | null,
  limit: number,
  includePresentations: JournalConnectorReplyPresentations = false
): JournalConnectorReplyRow[] {
  const cursor = after === null ? '' : 'AND delivery_id>?'
  const presenceOnly = includePresentations === 'presence'
  const presentationSelect = presenceOnly
    ? `CASE WHEN has_presentation=1 AND source='slack' AND outcome='answered'
        AND turn_item_id IS NOT NULL AND turn_item_id<>''
        THEN EXISTS (SELECT 1 FROM journal_slack_answer_presentations p
          WHERE p.session_id=journal_connector_replies.session_id
            AND p.epoch=journal_connector_replies.epoch
            AND p.turn_item_id=journal_connector_replies.turn_item_id)
        ELSE 0 END AS presentation_stored,`
    : includePresentations
      ? 'has_presentation,'
      : ''
  const rows = db
    .prepare(`SELECT ${REPLY_COLUMNS},${presentationSelect}
      CASE WHEN octet_length(prose)>? THEN substr(prose,1,?) ELSE prose END AS prose
      FROM journal_connector_replies INDEXED BY journal_connector_replies_owed
      WHERE account=? ${cursor} AND outcome IS NOT NULL AND sent_at IS NULL
      ORDER BY delivery_id LIMIT ?`)
    .all(
      JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
      JOURNAL_CONNECTOR_REPLY_PROSE_BYTES + 1,
      account,
      ...(after === null ? [] : [after]),
      limit
    )
  const presentations = new Map<string, SlackAnswerPresentation | undefined>()
  return rows.map((row) => {
    const reply = replyRowOf(row)
    const { fill } = reply
    if (presenceOnly) {
      if (Number(row.presentation_stored) === 1 && fill) {
        fill.presentationStored = true
      }
      return reply
    }
    if (
      !includePresentations ||
      row.has_presentation !== 1 ||
      reply.conversation.source !== 'slack' ||
      fill?.outcome !== 'answered' ||
      !fill.turnItemId
    ) {
      return reply
    }
    const { sessionId, epoch } = reply
    const key = JSON.stringify([sessionId, epoch, fill.turnItemId])
    if (!presentations.has(key)) {
      presentations.set(
        key,
        journalSlackAnswerPresentation(db, { sessionId, epoch, turnItemId: fill.turnItemId })
      )
    }
    const presentation = presentations.get(key)
    if (presentation) {
      fill.presentation = presentation
    }
    return reply
  })
}

function replyRowOf(row: Record<string, unknown>): JournalConnectorReplyRow {
  const outcome = JOURNAL_CONNECTOR_REPLY_OUTCOMES.find((known) => known === row.outcome)
  return {
    account: String(row.account),
    deliveryId: String(row.delivery_id),
    conversation: { source: String(row.source), externalId: String(row.external_id) },
    sessionId: String(row.session_id),
    epoch: String(row.epoch),
    messageId: String(row.message_id),
    queued: Number(row.queued) === 1,
    ...(row.cut_turn_id === null || row.cut_turn_id === undefined
      ? {}
      : {
          cut: {
            turnId: String(row.cut_turn_id),
            kind: row.cut_kind === 'usage_limit' ? ('usage_limit' as const) : ('restart' as const)
          }
        }),
    ...(row.claim_message_id === null || row.claim_message_id === undefined
      ? {}
      : { claimMessageId: String(row.claim_message_id) }),
    ...(row.quiet_rule === 'trailing' ? { quietRule: 'trailing' as const } : {}),
    ...(Number(row.empty_retried) === 1 ? { emptyRetried: true as const } : {}),
    // An unfilled row's failure is its usage-limit cut's, kept for that cut's close.
    ...(outcome === undefined && row.failure_json !== null && row.failure_json !== undefined
      ? { cutFailure: JSON.parse(String(row.failure_json)) }
      : {}),
    ...(outcome === undefined
      ? {}
      : {
          fill: {
            outcome,
            answerDeliveryId: String(row.answer_delivery_id),
            ...(row.turn_item_id === null ? {} : { turnItemId: String(row.turn_item_id) }),
            ...(row.prose === null ? {} : { prose: String(row.prose) }),
            ...(row.failure_json === null ? {} : { failure: JSON.parse(String(row.failure_json)) }),
            ...(row.links_json === null ? {} : { links: JSON.parse(String(row.links_json)) }),
            ...(row.took_ms === null || row.took_ms === undefined
              ? {}
              : { tookMs: Number(row.took_ms) }),
            ...(row.turn_started_at === null || row.turn_started_at === undefined
              ? {}
              : { turnStartedAt: Number(row.turn_started_at) }),
            ...(outcome === 'no_answer' && Number(row.tools_ran) === 1
              ? { toolsRan: true as const }
              : {}),
            filledAt: Number(row.filled_at)
          }
        })
  }
}
