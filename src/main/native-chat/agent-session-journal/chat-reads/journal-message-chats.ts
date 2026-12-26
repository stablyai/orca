// Finds messages across every chat, without opening any.
import type Database from '../../../sqlite/sync-database'
import { structuredAgentSessionMessageSendMutation } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { QUEUE_CARD_AUTOMATION_ID_SQL } from '../database/journal-submission-window-indexes'
import { readJournalDomainQueueRow } from '../journal-domain-queue-rows'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import { readCommandReceipt } from '../writing/command-receipt-table'

export type AutomationQueuedPrompts = {
  automationId: string
  /** Its runs' sends into a reused chat, whose cards don't name their automation. */
  reuseSendIds: readonly string[]
}

export type AutomationQueuedCard = {
  sessionId: string
  messageId: string
  fingerprint: string
  /** Absent on a card sent into a reused chat. */
  runId?: string
}

/** Chats whose current history holds a message by this id, sent or queued. No index leads with it:
 *  callers read this once per run Orca lost track of, never per message. */
export function readMessageChats(db: Database.Database, messageId: string): string[] {
  const current = 'JOIN journal_chat_state c ON c.session_id=r.session_id AND c.epoch=r.epoch'
  return db
    .prepare(
      `SELECT r.session_id FROM journal_submission_attempts r ${current} WHERE r.message_id=?1 AND r.current=1
      UNION SELECT r.session_id FROM journal_queue_cards r ${current} WHERE r.message_id=?1`
    )
    .all(messageId)
    .map((row) => String(row.session_id))
}

/** An edit in place keeps a card's id, but its words are then the person's, not what was sent. */
function holdsWhatWasSent(db: Database.Database, card: QueuedMessageRow): boolean {
  const read = readCommandReceipt(db, { kind: 'global' }, card.messageId)
  if (read.verdict !== 'readable') {
    return false
  }
  const { envelope } = structuredAgentSessionMessageSendMutation({
    sessionId: read.receipt.sessionId,
    clientOperationId: card.messageId,
    expectedRuntimeFence: null,
    delivery: 'queue-if-active',
    body: card.body
  })
  return envelope.payloadFingerprint === read.receipt.fingerprint
}

/** The automation's unsettled cards, in every chat's current history. The order index holds only
 *  unsettled cards, so this never reads a chat's settled history. */
export function readAutomationQueueCards(
  db: Database.Database,
  { automationId, reuseSendIds }: AutomationQueuedPrompts
): AutomationQueuedCard[] {
  return db
    .prepare(
      `SELECT q.session_id, q.message_id, q.revision, q.state, q.position, q.payload_json, q.item_owner_json
      FROM journal_queue_cards q INDEXED BY journal_queue_order
      CROSS JOIN journal_chat_state c ON c.session_id=q.session_id AND c.epoch=q.epoch
      WHERE q.state IN ('waiting','returned')
        AND (${QUEUE_CARD_AUTOMATION_ID_SQL}=? OR q.message_id IN (SELECT value FROM json_each(?)))`
    )
    .all(automationId, JSON.stringify(reuseSendIds))
    .flatMap((row) => {
      const sessionId = String(row.session_id)
      const { card } = readJournalDomainQueueRow(sessionId, row)
      const run = card.body.automationRun
      return run || holdsWhatWasSent(db, card)
        ? [
            {
              sessionId,
              messageId: card.messageId,
              fingerprint: card.fingerprint,
              ...(run ? { runId: run.runId } : {})
            }
          ]
        : []
    })
}
