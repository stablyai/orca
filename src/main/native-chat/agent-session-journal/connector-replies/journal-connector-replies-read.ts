import type Database from '../../../sqlite/sync-database'
import {
  JOURNAL_CONNECTOR_REPLY_OUTCOMES,
  JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
  type JournalConnectorAcknowledgement,
  type JournalConnectorReplyKey,
  type JournalConnectorReplyReadOptions,
  type JournalConnectorReplyRow
} from '../../../../shared/agent-session/journal/journal-connector-reply'

// The reply outbox's reads, on the journal's reader workers.

// Every column a row reads but prose, which a page reads bounded.
const OWED_COLUMNS = `account,delivery_id,source,external_id,session_id,epoch,message_id,queued,
  outcome,answer_delivery_id,turn_item_id,failure_json,links_json,took_ms,turn_started_at,filled_at,cut_turn_id,
  cut_kind,claim_message_id,tools_ran,empty_retried,binding_id`
const ALL_REPLY_COLUMNS = `${OWED_COLUMNS},prose,quiet_rule,directed_slack_ref,acknowledgements`

/** Rows not yet accepted: unfilled, or filled and unsent; one session's, specific keys, unfilled only, or every one. */
export function readJournalConnectorReplies(
  db: Database.Database,
  sessionId?: string,
  options?: JournalConnectorReplyReadOptions
): JournalConnectorReplyRow[] {
  const keys = options?.keys
  if (keys !== undefined) {
    if (keys.length === 0) {
      return []
    }
    const read =
      sessionId === undefined
        ? db.prepare(
            `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE account=? AND delivery_id=? AND sent_at IS NULL`
          )
        : db.prepare(
            `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE account=? AND delivery_id=? AND session_id=? AND sent_at IS NULL`
          )
    const rows: Record<string, unknown>[] = []
    for (const { account, deliveryId } of keys) {
      const row =
        sessionId === undefined
          ? read.get(account, deliveryId)
          : read.get(account, deliveryId, sessionId)
      if (row) {
        rows.push(row)
      }
    }
    return rows.map(replyRowOf)
  }
  if (options?.unfilledOnly) {
    const rows =
      sessionId === undefined
        ? db
            .prepare(
              `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE outcome IS NULL AND sent_at IS NULL`
            )
            .all()
        : db
            .prepare(
              `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE session_id=? AND outcome IS NULL AND sent_at IS NULL`
            )
            .all(sessionId)
    return rows.map(replyRowOf)
  }
  const rows =
    sessionId === undefined
      ? db
          .prepare(
            `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE sent_at IS NULL`
          )
          .all()
      : db
          .prepare(
            `SELECT ${ALL_REPLY_COLUMNS} FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL`
          )
          .all(sessionId)
  return rows.map(replyRowOf)
}

export type JournalConnectorDeliveryCheck = JournalConnectorReplyKey & {
  /** The chat of the conversation; null while it has none. */
  sessionId: string | null
  /** Also looks into every chat of this workspace: a chat has a message before it is linked. */
  workspaceId?: string
}

export type UnsentJournalConnectorReplyOptions = {
  account?: string
  excludeDeliveryIds?: readonly string[]
}

/** Whether an answer to one conversation may still be unsent: one indexed probe. With `turnStartedAt`,
 *  checks that turn (or an unfilled/recovered row without one); without it, checks any open row except
 *  an unclaimed usage-limit pause, optionally scoped by account and excluding refused delivery ids. */
export function hasUnsentJournalConnectorReply(
  db: Database.Database,
  sessionId: string,
  conversation: { source: string; externalId: string },
  turnStartedAt?: number,
  options?: UnsentJournalConnectorReplyOptions
): boolean {
  if (turnStartedAt === undefined) {
    const params: string[] = [sessionId, conversation.source, conversation.externalId]
    let extra = ''
    if (options?.account !== undefined) {
      extra += ' AND account=?'
      params.push(options.account)
    }
    if (options?.excludeDeliveryIds?.length) {
      extra += ' AND delivery_id NOT IN (SELECT value FROM json_each(?))'
      params.push(JSON.stringify(options.excludeDeliveryIds))
    }
    return (
      db
        .prepare(
          `SELECT 1 FROM journal_connector_replies
            WHERE session_id=? AND sent_at IS NULL AND source=? AND external_id=?
              AND (outcome IS NOT NULL OR cut_kind IS NULL OR cut_kind!='usage_limit' OR claim_message_id IS NOT NULL)${extra}
            LIMIT 1`
        )
        .get(...params) !== undefined
    )
  }
  return (
    db
      .prepare(
        `SELECT 1 FROM journal_connector_replies WHERE session_id=? AND sent_at IS NULL
          AND source=? AND external_id=? AND (turn_started_at=? OR turn_started_at IS NULL) LIMIT 1`
      )
      .get(sessionId, conversation.source, conversation.externalId, turnStartedAt) !== undefined
  )
}

/** Whether a chat took a delivery, also once its answer is sent and its outbox row gone. A repeated
 *  try of it counts too: its id goes on after a slash. */
export function hasJournalConnectorDelivery(
  db: Database.Database,
  { account, deliveryId, sessionId, workspaceId }: JournalConnectorDeliveryCheck
): boolean {
  const chats = `session_id IN (SELECT ?3 UNION SELECT session_id FROM journal_chat_state
    WHERE workspace_id=?4)`
  const stamp = (field: string) => `CASE WHEN json_valid(payload_json)
    THEN json_extract(payload_json,'$.body.connectorDelivery.${field}') END`
  const id = stamp('deliveryId')
  const stamped = `${stamp('account')}=?1 AND (${id}=?2 OR (${id}>=?2||'/' AND ${id}<?2||'0'))`
  return (
    db
      .prepare(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM journal_connector_replies WHERE account=?1
            AND (delivery_id=?2 OR (delivery_id>=?2||'/' AND delivery_id<?2||'0')))
          OR EXISTS (SELECT 1 FROM journal_items INDEXED BY journal_items_user_message
            WHERE ${chats} AND hidden=0 AND kind='message' AND message_role='user' AND ${stamped})
          OR EXISTS (SELECT 1 FROM journal_queue_cards WHERE ${chats} AND ${stamped})`
      )
      .get(account, deliveryId, sessionId, workspaceId ?? null) !== undefined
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
  limit: number
): JournalConnectorReplyRow[] {
  return db
    .prepare(`SELECT ${OWED_COLUMNS},
      CASE WHEN octet_length(prose)>? THEN substr(prose,1,?) ELSE prose END AS prose
      FROM journal_connector_replies
      WHERE account=? AND (? IS NULL OR delivery_id>?) AND outcome IS NOT NULL AND sent_at IS NULL
      ORDER BY delivery_id LIMIT ?`)
    .all(
      JOURNAL_CONNECTOR_REPLY_PROSE_BYTES,
      JOURNAL_CONNECTOR_REPLY_PROSE_BYTES + 1,
      account,
      after,
      after,
      limit
    )
    .map(replyRowOf)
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
    ...(typeof row.binding_id === 'string' && row.binding_id ? { bindingId: row.binding_id } : {}),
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
    ...(typeof row.directed_slack_ref === 'string' ? { directedSlack: true as const } : {}),
    ...(Number(row.acknowledgements) > 0 ? { acknowledged: true as const } : {}),
    ...(outcome === undefined && Number(row.tools_ran) === 1
      ? { retryToolsRan: true as const }
      : {}),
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

export function updateJournalConnectorAcknowledgement(
  db: Database.Database,
  evidence: JournalConnectorAcknowledgement
): JournalConnectorReplyKey[] {
  const { sessionId, epoch } = evidence
  if ('refused' in evidence) {
    const release = db.prepare(`UPDATE journal_connector_replies
      SET acknowledgements=MAX(0,acknowledgements-1),
        outcome=CASE WHEN outcome='quiet' AND MAX(0,acknowledgements-1)=0 THEN 'no_answer' ELSE outcome END
      WHERE account=? AND delivery_id=? AND session_id=? AND epoch=?
        AND sent_at IS NULL AND acknowledgements>0
        AND (outcome IS NULL OR outcome='quiet')`)
    for (const { account, deliveryId } of evidence.refused) {
      release.run(account, deliveryId, sessionId, epoch)
    }
    return []
  }
  const { externalId, turnItemId, openerKeys, messageRef } = evidence
  // Probe only directed, unsettled deliveries in this thread. An indexed dispatch receipt proves
  // a steer, so repeated actions never load the turn's transcript or its sends.
  return db
    .prepare(`UPDATE journal_connector_replies AS reply INDEXED BY journal_connector_replies_ack
      SET acknowledgements=COALESCE(acknowledgements,0)+1
      WHERE reply.session_id=? AND reply.epoch=? AND reply.external_id=? AND reply.source='slack'
        AND reply.outcome IS NULL AND reply.directed_slack_ref IS NOT NULL
        AND (? IS NULL OR reply.directed_slack_ref=?)
        AND ((reply.account,reply.delivery_id) IN (
          SELECT json_extract(value,'$.account'),json_extract(value,'$.deliveryId') FROM json_each(?)
        ) OR (reply.cut_turn_id IS NULL AND EXISTS (
          SELECT 1 FROM journal_submission_attempts AS send INDEXED BY journal_submission_head
          JOIN journal_items AS message
            ON message.session_id=send.session_id AND message.epoch=send.epoch AND message.item_id=send.item_id
          WHERE send.session_id=reply.session_id AND send.epoch=reply.epoch
            AND send.message_id=COALESCE(reply.ack_message_id,reply.message_id) AND send.current=1 AND send.steer_turn_item_id=?
            AND message.hidden=0 AND message.root=1
        )) OR (reply.cut_turn_id IS NULL AND reply.ack_message_id IS NULL AND EXISTS (
          -- A row saved before ack_message_id: its card's handed-over send, by admission family.
          SELECT 1 FROM journal_submission_attempts AS send INDEXED BY journal_submission_family
          JOIN journal_items AS message
            ON message.session_id=send.session_id AND message.epoch=send.epoch AND message.item_id=send.item_id
          WHERE send.session_id=reply.session_id AND send.epoch=reply.epoch
            AND send.admission_family_id=reply.message_id AND send.current=1 AND send.steer_turn_item_id=?
            AND message.hidden=0 AND message.root=1
        ))) RETURNING account,delivery_id`)
    .all(
      sessionId,
      epoch,
      externalId,
      messageRef ?? null,
      messageRef ?? null,
      JSON.stringify(openerKeys),
      turnItemId,
      turnItemId
    )
    .map((row) => ({ account: String(row.account), deliveryId: String(row.delivery_id) }))
}

/** Drops every open and filled row for a disconnected account so reconnecting never replays old answers. */
export function discardJournalConnectorReplies(db: Database.Database, account: string): number {
  return Number(
    db.prepare('DELETE FROM journal_connector_replies WHERE account=?').run(account).changes
  )
}
