// A replaced Home Chat's open incoming requests go to the Chat that replaced it, under the same ids, so
// their senders keep waiting for one answer instead of hearing that the request was dropped.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { mailTakerKey, sessionMailTaker } from '../runtime/orchestration/db/messages/mail-taker'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { clipTitle } from './bot-side-chat-active-runs'

/** Already read in the replaced Chat, so the new one is told of it and never sent it again. */
export type ReadBotRequest = {
  id: string
  purpose: string
  sender: string | null
  subject: string | null
}

type CarriedBotRequests = {
  read: ReadBotRequest[]
  /** The new mailbox and each type of the unread ones it is still to be handed. */
  unread: { mailbox: string; type: string }[]
  /** Mailboxes whose old cards still hold some of the unread ones. */
  heldIn: string[]
}

const NONE: CarriedBotRequests = { read: [], unread: [], heldIn: [] }
const LISTED = 10

// Read requests in a Run mailbox come too when no other live chat coordinates that Run: a finished Run
// is unbound here, and nothing would answer them. Unread Run mail follows its Run.
const OPEN_REQUESTS_SQL = `SELECT m.id, m.type, m.read, m.subject, r.purpose,
    CASE WHEN json_valid(r.record) THEN json_extract(r.record, '$.fromBotName') END AS sender
  FROM open_bot_requests o
  CROSS JOIN bot_requests r ON r.message_id = o.message_id
  CROSS JOIN messages m ON m.id = o.message_id
  WHERE r.to_bot_id = ?1 AND (
    m.to_handle IN (SELECT value FROM json_each(?2))
    OR (m.read = 1 AND EXISTS (
      SELECT 1 FROM run_coordinator_handles h JOIN runs ON runs.id = h.run_id
      WHERE m.to_handle = 'run:' || h.run_id
        AND h.terminal_handle IN (SELECT value FROM json_each(?2))
        AND (runs.coordinator_orca_session_id IS NULL
          OR runs.coordinator_orca_session_id IN (SELECT value FROM json_each(?3))))))
  ORDER BY m.sequence`

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function moveOpenRequests(
  db: OrchestrationDb,
  botId: string,
  from: readonly OrcaSessionId[],
  to: OrcaSessionId
): CarriedBotRequests {
  const mailbox = formatOrcaSessionAddress(to)
  const mailboxes = from.map((id) => formatOrcaSessionAddress(id))
  return runLifecycleWriteTransaction(db.db, 'carry_bot_requests', () => {
    const rows = db.db
      .prepare(OPEN_REQUESTS_SQL)
      .all(botId, JSON.stringify(mailboxes), JSON.stringify(from))
    if (rows.length === 0) {
      return NONE
    }
    const ids = JSON.stringify(rows.map((row) => row.id))
    db.db
      .prepare('UPDATE messages SET to_handle = ? WHERE id IN (SELECT value FROM json_each(?))')
      .run(mailbox, ids)
    // One the old Chat was only pointed at is handed to the new one; one still in a card there is
    // released by that card's own settlement, which knows whether the agent took it.
    db.db
      .prepare(
        `UPDATE messages
         SET delivered_at = NULL, pointer_pty_id = NULL, pointer_process_incarnation = NULL
         WHERE id IN (SELECT value FROM json_each(?)) AND read = 0 AND pointer_enter_pending = 0
           AND id NOT IN (SELECT message_id FROM structured_mail_sends)`
      )
      .run(ids)
    // A question still owed its answer (a worker started for it runs on) waits on the new Chat now.
    db.db
      .prepare(
        `UPDATE bot_requests SET taken_by = ?1
         WHERE message_id IN (SELECT value FROM json_each(?2)) AND awaiting = 1
           AND taken_by IN (SELECT 'session:' || value FROM json_each(?3))`
      )
      .run(mailTakerKey(sessionMailTaker(to)), ids, JSON.stringify(from))
    const unread = rows.filter((row) => row.read === 0)
    return {
      read: rows.flatMap((row) => {
        const id = text(row.id)
        const purpose = text(row.purpose)
        return row.read !== 0 && id && purpose
          ? [{ id, purpose, sender: text(row.sender), subject: clipTitle(text(row.subject)) }]
          : []
      }),
      unread: [...new Set(unread.flatMap((row) => text(row.type) ?? []))].map((type) => ({
        mailbox,
        type
      })),
      heldIn: unread.length > 0 ? mailboxes.filter((old) => db.hasStructuredMailSend(old)) : []
    }
  })
}

/** The handover notice's line for the ones already read. */
export function readRequestsLine(read: readonly ReadBotRequest[], mailbox: string): string {
  if (read.length === 0) {
    return ''
  }
  const shown = read
    .slice(-LISTED)
    .map(
      ({ id, purpose, sender, subject }) =>
        `${purpose} ${id}${sender ? ` from ${sender}` : ''}${subject ? ` "${subject}"` : ''}`
    )
    .join(', ')
  const more =
    read.length > LISTED
      ? ` (+${read.length - LISTED} more: \`orca orchestration inbox --terminal ${mailbox}\`)`
      : ''
  return `Incoming requests you already read there and haven't answered: ${shown}${more}. They are not sent again and may already be done, so check before redoing any; answer each with \`orca orchestration reply --id <msg> --body '<answer>'\`.`
}

/** Call before the replaced Chat's Runs move, while they still name it. Requests that could not move
 *  stay for `dropReplacedChatMail` to end. */
export function carryOpenBotRequests(
  runtime: OrcaRuntimeService,
  botId: string,
  replacedSessionId: string,
  nextSessionId: string
): CarriedBotRequests {
  const db = runtime.getExistingOrchestrationDb()
  if (!db || !isOrcaSessionId(replacedSessionId) || !isOrcaSessionId(nextSessionId)) {
    return NONE
  }
  const from = [...new Set([canonicalOrcaSessionId(replacedSessionId), replacedSessionId])]
  try {
    return moveOpenRequests(db, botId, from, canonicalOrcaSessionId(nextSessionId))
  } catch (error) {
    console.warn('[bots] could not move open requests to the new Home Chat', error)
    return NONE
  }
}

/** Hands the new Chat the unread ones, once the old Chat's cards of them are gone. */
export async function deliverCarriedRequests(
  runtime: OrcaRuntimeService,
  { heldIn, unread }: CarriedBotRequests
): Promise<void> {
  if (heldIn.length > 0) {
    await runtime.structuredSessionMail.settleMoved(heldIn)
  }
  for (const { mailbox, type } of unread) {
    runtime.notifyMessageArrived(mailbox, type)
  }
}
