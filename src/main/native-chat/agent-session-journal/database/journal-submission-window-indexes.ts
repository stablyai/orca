import type Database from '../../../sqlite/sync-database'
import { ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND } from '#shared/agent-session/failures/agent-session-failure'
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './journal-producer-ordinal-index'

/** The queued card a send carried, as the operation window reads it. */
export const SEND_QUEUED_CARD_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)`
/** A visible row a send can sit on (its prompt, the provider's copy, its turn): never a tool call
 *  or diff, which a long turn holds thousands of. */
export const SEND_PLACE_ROW_SQL = `hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff'))`
/** Visible rows that can contribute to a conversation outline; skips tool-call and diff overflow rows. */
export const OUTLINE_SOURCE_ROW_SQL = `${SEND_PLACE_ROW_SQL} AND outline_source_json IS NOT NULL`
/** Settled send states that bot-group rooms render from journal history. */
export const SETTLED_SEND_STATE_SQL = `dispatch_state IN ('accepted','rejected')`
/** Root turn rows indexed by opener and sequence for earlier-operation range seeks. */
export const OPENER_TURN_ROW_SQL = `hidden=0 AND root=1 AND turn_id IS NOT NULL`
/** The settled send a queued card was consumed as, indexed without reading card bodies. */
export const QUEUE_CARD_CONSUMED_AS_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END)`
export const QUEUE_SENT_TIME_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.sentAt') END)`
export const JOURNAL_SUBMISSION_PERSON_TIME_INDEX = `CREATE INDEX IF NOT EXISTS journal_submission_person_time
  ON journal_submission_attempts(session_id, epoch, submitted_at DESC)
  WHERE dispatch_state='accepted' AND admitted_personal=1;`
export const JOURNAL_SUBMISSION_PERSON_CARD_INDEX = `CREATE INDEX IF NOT EXISTS journal_submission_person_card
  ON journal_submission_attempts(session_id, epoch, ${SEND_QUEUED_CARD_SQL})
  WHERE dispatch_state='accepted' AND admitted_personal=1 AND ${SEND_QUEUED_CARD_SQL} IS NOT NULL;`
export const JOURNAL_QUEUE_SENT_TIME_INDEX = `CREATE INDEX IF NOT EXISTS journal_queue_sent_time
  ON journal_queue_cards(session_id, epoch, ${QUEUE_SENT_TIME_SQL} DESC, message_id)
  WHERE ${QUEUE_SENT_TIME_SQL} IS NOT NULL;`
export const PERSONAL_QUEUE_CARD_SQL = `state IN ('waiting','returned')
  AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.from') IS NULL
    AND json_extract(payload_json,'$.unattended') IS NOT 1 END)`
export const JOURNAL_QUEUE_PERSON_PENDING_INDEX = `CREATE INDEX IF NOT EXISTS journal_queue_person_pending
  ON journal_queue_cards(session_id, epoch, position, message_id)
  WHERE ${PERSONAL_QUEUE_CARD_SQL};`
/** A queued card's sender kind ('agent' for another agent's card); a malformed payload has none. */
export const QUEUE_CARD_SENDER_KIND_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.from.kind') END)`
/** The automation whose run queued a card; a malformed payload has none. */
export const QUEUE_CARD_AUTOMATION_ID_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.automationRun.automation.id') END)`
/** The turn row a send was answered in, as the operation window reads it. */
export const SEND_ANSWERED_TURN_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END)`
/** Matches a status row's usage-limit failure kind without indexing non-usage-limit statuses. */
export const JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.failure.kind') END)='usageLimitReached'`
const JOURNAL_ITEMS_USAGE_LIMIT_STATUS_INDEX = `CREATE INDEX IF NOT EXISTS journal_items_usage_limit_status
  ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal, item_id)
  WHERE hidden=0 AND root=1 AND kind='status' AND turn_item_id IS NOT NULL AND ${JOURNAL_USAGE_LIMIT_STATUS_FAILURE_SQL};`

export const JOURNAL_TURN_WORK_KIND_SQL = `kind IN ('message','tool-call','diff')`
const JOURNAL_ITEMS_TURN_WORK_POSITION_INDEX = `CREATE INDEX IF NOT EXISTS journal_items_turn_work_position
  ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal)
  WHERE hidden=0 AND turn_item_id IS NOT NULL AND ${JOURNAL_TURN_WORK_KIND_SQL};`

/** Matches an Antigravity status row marked at classification time as an exact prediction permission denial. */
export const JOURNAL_PREDICTION_DENIED_STATUS_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.providerFrame.kind') END)='${ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND}'`
export const JOURNAL_ITEMS_PREDICTION_DENIED_STATUS_INDEX = `CREATE INDEX IF NOT EXISTS journal_items_prediction_denied_status
  ON journal_items(session_id, epoch, turn_item_id, sequence, sequence_index, ordinal, item_id)
  WHERE hidden=0 AND root=1 AND kind='status' AND turn_item_id IS NOT NULL AND ${JOURNAL_PREDICTION_DENIED_STATUS_SQL};`

export const JOURNAL_SUBMISSION_QUEUED_CARD_SETTLED_INDEX = `CREATE INDEX IF NOT EXISTS journal_submission_queued_card_settled
  ON journal_submission_attempts(session_id, epoch, ${SEND_QUEUED_CARD_SQL}) WHERE current=1 AND ${SETTLED_SEND_STATE_SQL};`

/** The fence a send was handed over at, or settled at when it never was: a late acceptance keeps its old one. */
export const SEND_EFFECTIVE_FENCE_SQL = `COALESCE(handover_fence, dispatch_fence)`
export const JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX = `CREATE INDEX IF NOT EXISTS journal_submission_accepted_fence
  ON journal_submission_attempts(session_id, epoch, ${SEND_EFFECTIVE_FENCE_SQL})
  WHERE dispatch_state='accepted' AND accepted_sequence IS NOT NULL;`

/** Handed-over unsettled sends, indexed so Claude acquisition never scans legacy unknown rows. */
export const SEND_HANDED_OVER_SQL = `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.handedOverAt') END)`
export const JOURNAL_SUBMISSION_UNSETTLED_HANDED_OVER_INDEX = `CREATE INDEX IF NOT EXISTS journal_submission_unsettled_handed_over
  ON journal_submission_attempts(session_id, epoch, ordinal, message_id)
  WHERE current=1 AND dispatch_state IN ('pending','unknown') AND ${SEND_HANDED_OVER_SQL} IS NOT NULL;`

export const JOURNAL_QUEUE_CONSUMED_AS_INDEX = `CREATE INDEX IF NOT EXISTS journal_queue_consumed_as
  ON journal_queue_cards(session_id, epoch, message_id, ${QUEUE_CARD_CONSUMED_AS_SQL}) WHERE ${QUEUE_CARD_CONSUMED_AS_SQL} IS NOT NULL;`

/** Each Claude input reads its chat's upload claims; the primary key leads with the upload. */
export const AGENT_SESSION_ATTACHMENT_CLAIMS_SESSION_INDEX = `CREATE INDEX IF NOT EXISTS agent_session_attachment_claims_session
  ON agent_session_attachment_claims(session_id, upload_id);`

/** Root user/assistant messages indexed by sequence so AI Vault discovery avoids walking tool calls and diffs. */
export const JOURNAL_ITEMS_ROOT_CHAT_MESSAGE_INDEX = `CREATE INDEX IF NOT EXISTS journal_items_root_chat_message
  ON journal_items(session_id, epoch, sequence)
  WHERE hidden=0 AND root=1 AND kind='message' AND message_role IN ('user','assistant');`

// No user_version change: older builds never name these indexes, and SQLite keeps them current on
// every write. They let a window through one turn find its sends without visiting every send.
const JOURNAL_BASELINE_LOOKUP_INDEXES = `
CREATE INDEX IF NOT EXISTS journal_submission_queued_card
  ON journal_submission_attempts(session_id, epoch, ${SEND_QUEUED_CARD_SQL}) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_submission_answered_turn
  ON journal_submission_attempts(session_id, epoch, ${SEND_ANSWERED_TURN_SQL}) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_submission_provider_item
  ON journal_submission_attempts(session_id, epoch, provider_item_id) WHERE current=1;
CREATE INDEX IF NOT EXISTS journal_items_send_place
  ON journal_items(session_id, epoch, sequence, item_id) WHERE ${SEND_PLACE_ROW_SQL};`

// Additive post-v1.4.274 indexes created eagerly only on brand-new databases; populated upgrades
// build them lazily after the host is serving rather than scanning tables during open.
const JOURNAL_NEW_DB_ITEMS_INDEXES = `
${JOURNAL_SUBMISSION_PERSON_TIME_INDEX}
${JOURNAL_SUBMISSION_PERSON_CARD_INDEX}
${JOURNAL_QUEUE_SENT_TIME_INDEX}
${JOURNAL_QUEUE_PERSON_PENDING_INDEX}
${JOURNAL_SUBMISSION_QUEUED_CARD_SETTLED_INDEX}
${JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX}
${JOURNAL_SUBMISSION_UNSETTLED_HANDED_OVER_INDEX}
${JOURNAL_QUEUE_CONSUMED_AS_INDEX}
${JOURNAL_PRODUCER_ORDINAL_INDEX}
${JOURNAL_ITEMS_USAGE_LIMIT_STATUS_INDEX}
${JOURNAL_ITEMS_TURN_WORK_POSITION_INDEX}
${JOURNAL_ITEMS_PREDICTION_DENIED_STATUS_INDEX}
${AGENT_SESSION_ATTACHMENT_CLAIMS_SESSION_INDEX}
${JOURNAL_ITEMS_ROOT_CHAT_MESSAGE_INDEX}
CREATE INDEX IF NOT EXISTS journal_items_root_turn_position
  ON journal_items(session_id, epoch, sequence, sequence_index, ordinal, item_id) WHERE ${OPENER_TURN_ROW_SQL};
CREATE INDEX IF NOT EXISTS journal_items_outline_source
  ON journal_items(session_id, epoch, sequence, sequence_index, ordinal) WHERE ${OUTLINE_SOURCE_ROW_SQL};
CREATE INDEX IF NOT EXISTS journal_items_opener_sequence
  ON journal_items(session_id, epoch, opener_item_id, sequence) WHERE ${OPENER_TURN_ROW_SQL};`

// Same terms: deleting a chat finds its one tab without scanning every tab.
const AGENT_SESSION_TAB_LOOKUP_INDEX = `
CREATE INDEX IF NOT EXISTS agent_session_tabs_session ON agent_session_tabs(session_id);`

/** Lookup indexes added without a user_version change. */
export function ensureJournalLookupIndexes(
  db: Database.Database,
  includeNewItemsIndexes = false
): void {
  db.exec(
    includeNewItemsIndexes
      ? `${JOURNAL_BASELINE_LOOKUP_INDEXES}${JOURNAL_NEW_DB_ITEMS_INDEXES}${AGENT_SESSION_TAB_LOOKUP_INDEX}`
      : `DROP INDEX IF EXISTS journal_queue_person_cards;
         ${JOURNAL_BASELINE_LOOKUP_INDEXES}${AGENT_SESSION_TAB_LOOKUP_INDEX}`
  )
}
