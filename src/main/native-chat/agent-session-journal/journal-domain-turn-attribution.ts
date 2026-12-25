import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorDelivery } from '../../../shared/agent-session/journal/agent-journal-bot-message-fields'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { connectorReplyStampsOf } from '../../../shared/agent-session/journal/journal-connector-reply-turn'
import { journalTurnAnsweredMessages } from '../../../shared/agent-session/journal/journal-turn-answered-messages'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isConversationReport } from '../../external-conversations/external-conversation-turn-opener'
import { journalDomainContextHead } from './journal-sql-continuation-context'
import { journalCanonicalItemId, journalVisibleItem } from './journal-sql-item-reads'
import type { JournalSqlScope } from './journal-sql-scope'

type JournalConversation = AgentJournalConnectorDelivery['conversation']

/** Whom a turn acts for rests on its opener and the deliveries it answered (connectorReplyTurnStamps).
 *  messages: those it answered (journalTurnAnsweredMessages). stamps and messages null: no turn
 *  row, so nothing is proven. */
export type JournalTurnAttribution = {
  cursor: AgentJournalCursor
  turnItemId: string | null
  opener: AgentJournalRenderItem | null
  stamps: AgentJournalConnectorDelivery[] | null
  messages: AgentJournalRenderItem[] | null
}

/** A turn's row, opener and steered sends, each found by index: work is the turn's own rows (every
 *  send steered into it, all needed to prove none was a delivery), never the chat's send history (an
 *  operation window scans every current send). `through`: the sequence its end was read at; a row
 *  written later is not the ended turn's. */
export function readJournalDomainTurnAttribution(
  scope: JournalSqlScope,
  turnId: string,
  through: number
): JournalTurnAttribution {
  const cursor = journalDomainContextHead(scope.db, scope)
  const ended = (item: AgentJournalRenderItem | null) =>
    item && item.sequence <= through ? item : null
  const row = ended(turnRow(scope, turnId, through))
  if (!row) {
    return { cursor, turnItemId: null, opener: null, stamps: null, messages: null }
  }
  const opener = turnOpener(scope, row, through)
  const sends = scope.db
    .prepare(`SELECT payload_json FROM journal_submission_attempts INDEXED BY journal_submission_steer
    WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
    ORDER BY accepted_sequence,ordinal`)
    .all(...scope.prefix, row.itemId)
  const submissions = sends.map((send) =>
    scope.decode<AgentJournalSubmission>(scope.examined(send).payload_json)
  )
  const items = submissions.flatMap((submission) => {
    const key = agentJournalSubmissionKey(submission.clientMessageId)
    const item = ended(journalVisibleItem(scope.db, scope.prefix, key))
    return item ? [item] : []
  })
  const messages = journalTurnAnsweredMessages({ items, submissions }, opener, row.itemId)
  return {
    cursor,
    turnItemId: row.itemId,
    opener,
    stamps: connectorReplyStampsOf(opener, messages),
    messages
  }
}

/** The messages a turn has so far; one handed over but not yet taken in is not among them. */
export const readJournalDomainTurnMessages = (scope: JournalSqlScope, turnId: string) =>
  readJournalDomainTurnAttribution(scope, turnId, Number.MAX_SAFE_INTEGER).messages ?? []

/** Whether a turn's opener or any send steered into it carries a delivery or continuation claim for
 *  `conversation`; stops at the first match and returns only the boolean across the reader boundary. */
export function readJournalDomainTurnAnswersConversation(
  scope: JournalSqlScope,
  turnId: string,
  conversation: { source: string; externalId: string }
): boolean {
  const row = turnRow(scope, turnId, Number.MAX_SAFE_INTEGER)
  if (!row) {
    return false
  }
  if (itemAnswersConversation(turnOpener(scope, row, Number.MAX_SAFE_INTEGER), conversation)) {
    return true
  }
  const sends = scope.db.prepare(
    `SELECT payload_json FROM journal_submission_attempts INDEXED BY journal_submission_steer
    WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
    ORDER BY accepted_sequence,ordinal`
  )
  for (const send of sends.iterate(...scope.prefix, row.itemId)) {
    const submission = scope.decode<AgentJournalSubmission>(scope.examined(send).payload_json)
    if (
      submission.answeredInTurn?.via !== 'steer' ||
      submission.answeredInTurn.turnItemId !== row.itemId
    ) {
      continue
    }
    const item = journalVisibleItem(
      scope.db,
      scope.prefix,
      agentJournalSubmissionKey(submission.clientMessageId)
    )
    if (itemAnswersConversation(item, conversation)) {
      return true
    }
  }
  return false
}

/** The outside conversation every request in this chat came from; null when any came from elsewhere.
 *  Orca's own continues and reports on that conversation's work ask for nothing new. */
export function readJournalDomainOnlyAsker(
  scope: JournalSqlScope,
  through: AgentJournalCursor
): JournalConversation | null {
  // A rewind since then may have dropped a request from elsewhere.
  if (journalDomainContextHead(scope.db, scope).epoch !== through.epoch) {
    return null
  }
  const rows = scope.db.prepare(`SELECT payload_json FROM journal_items
    INDEXED BY journal_items_user_message WHERE session_id=? AND epoch=? AND hidden=0
    AND kind='message' AND message_role='user' AND root=1 AND sequence<=? ORDER BY ordinal DESC`)
  let only: JournalConversation | null = null
  for (const row of rows.iterate(...scope.prefix, through.sequence)) {
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    if (body.kind !== 'message') {
      return null
    }
    // A delivery edited in Orca keeps its stamp but is the editor's own request.
    const asker =
      body.connectorConversation ??
      (body.origin === 'connector' ? body.connectorDelivery?.conversation : undefined)
    if (asker) {
      if (only && (only.source !== asker.source || only.externalId !== asker.externalId)) {
        return null
      }
      only = asker
    } else if (
      body.origin !== 'restart-continuation' &&
      !(body.command?.name === 'compact' && !body.command.instructions) &&
      !isConversationReport(body)
    ) {
      return null
    }
  }
  return only
}

/** A message stamped with this conversation's delivery, or a continuation claiming its requests; a
 *  message typed in Orca carries neither. */
export function itemAnswersConversation(
  item: AgentJournalRenderItem | null,
  conversation: { source: string; externalId: string }
): boolean {
  const body = item?.body.kind === 'message' ? item.body : null
  if (!body) {
    return false
  }
  const matches = (stamp: { conversation: { source: string; externalId: string } }) =>
    stamp.conversation.source === conversation.source &&
    stamp.conversation.externalId === conversation.externalId
  return (
    (body.connectorDelivery !== undefined && matches(body.connectorDelivery)) ||
    (body.connectorClaim?.origin?.some(matches) ?? false)
  )
}

function turnOpener(
  scope: JournalSqlScope,
  row: AgentJournalRenderItem,
  through: number
): AgentJournalRenderItem | null {
  const turn = readAgentJournalTurn(row.body)
  if (!turn) {
    return row.body.kind === 'message' && row.body.role === 'user' ? row : null
  }
  if (!turn.userItemId) {
    return null
  }
  const item = journalVisibleItem(
    scope.db,
    scope.prefix,
    journalCanonicalItemId(scope.db, scope.prefix)(turn.userItemId)
  )
  return item && item.sequence <= through ? item : null
}

/** The turn's own root row: its lifecycle record by turn id, else the item the id names. */
function turnRow(
  scope: JournalSqlScope,
  turnId: string,
  through: number
): AgentJournalRenderItem | null {
  const named = scope.db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_named_turn
    WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0 AND root=1 AND sequence<=?
    ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1`)
    .get(...scope.prefix, turnId, through)
  const item = journalVisibleItem(scope.db, scope.prefix, named ? String(named.item_id) : turnId)
  return item && isRootAgentJournalItem(item) ? item : null
}
