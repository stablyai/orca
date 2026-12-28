// A replaced Home Chat's open incoming requests go to the Chat that replaced it, under the same ids, so
// their senders keep waiting for one answer instead of hearing that the request was dropped.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { mailTakerKey, sessionMailTaker } from '../../runtime/orchestration/db/messages/mail-taker'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { clipTitle } from '../runs/bot-side-chat-active-runs'

/** Already read in the replaced Chat, so the new one is told of it and never sent it again. */
export type ReadBotRequest = {
  id: string
  purpose: string
  sender: string | null
  subject: string | null
}

type CarriedBotRequests = {
  replaced: OrcaSessionId
  next: OrcaSessionId
  read: ReadBotRequest[]
  /** Mail types of the ones the new Chat is still to be sent. */
  unreadTypes: string[]
}

type MovedBotRequests = {
  /** Every one moved, by id, and those the replaced Chat had read or been sent as a card. */
  ids: string[]
  reachedOld: string[]
  /** Old mailboxes whose cards still hold some of the unread ones. */
  heldIn: string[]
}

const LISTED = 10
const CARD_RETRY_WINDOW_MS = 1_000

// Read requests in a Run mailbox come too when no other live chat coordinates that Run: a finished Run
// is unbound here, and nothing would answer them. Unread Run mail follows its Run.
const OPEN_REQUESTS_SQL = `SELECT m.id, m.read,
    EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id) AS held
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

const CARRIED_REQUESTS_SQL = `SELECT m.id, m.type, m.read, m.subject, r.purpose,
    CASE WHEN json_valid(r.record) THEN json_extract(r.record, '$.fromBotName') END AS sender
  FROM json_each(?1) moved
  CROSS JOIN open_bot_requests o ON o.message_id = moved.value
  CROSS JOIN bot_requests r ON r.message_id = o.message_id
  CROSS JOIN messages m ON m.id = o.message_id
  WHERE m.to_handle = ?2
  ORDER BY m.sequence`

const STILL_HELD_SQL = `SELECT s.message_id AS id FROM structured_mail_sends s
  CROSS JOIN messages m ON m.id = s.message_id
  WHERE s.message_id IN (SELECT value FROM json_each(?1)) AND m.read = 0
    AND s.mailbox_handle IN (SELECT value FROM json_each(?2)) AND m.to_handle = ?3
    AND m.id IN (SELECT message_id FROM open_bot_requests)`

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function inOneWrite<T>(db: OrchestrationDb, write: () => T): T {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.db.exec('COMMIT')
    return result
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

/** A question still owed its answer (a worker started for it runs on) waits on the Chat that has it. */
function moveQuestionTakes(
  db: OrchestrationDb,
  ids: string,
  from: readonly string[],
  to: string
): void {
  db.db
    .prepare(
      `UPDATE bot_requests SET taken_by = ?1
       WHERE message_id IN (SELECT value FROM json_each(?2)) AND awaiting = 1
         AND taken_by IN (SELECT 'session:' || value FROM json_each(?3))`
    )
    .run(mailTakerKey(sessionMailTaker(to)), ids, JSON.stringify(from))
}

/** One the old Chat was only pointed at, or whose card was cancelled there, is still to be handed to the
 *  new one. One still in a card waits for that card's own settlement, which knows if the agent took it. */
function markUnheldUndelivered(db: OrchestrationDb, ids: string): void {
  db.db
    .prepare(
      `UPDATE messages
       SET delivered_at = NULL, pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE id IN (SELECT value FROM json_each(?)) AND read = 0 AND pointer_enter_pending = 0
         AND id NOT IN (SELECT message_id FROM structured_mail_sends)`
    )
    .run(ids)
}

function moveOpenRequests(
  db: OrchestrationDb,
  botId: string,
  from: readonly OrcaSessionId[],
  to: OrcaSessionId
): MovedBotRequests | null {
  const mailbox = formatOrcaSessionAddress(to)
  const mailboxes = from.map((id) => formatOrcaSessionAddress(id))
  return inOneWrite(db, () => {
    const rows = db.db
      .prepare(OPEN_REQUESTS_SQL)
      .all(botId, JSON.stringify(mailboxes), JSON.stringify(from))
    if (rows.length === 0) {
      return null
    }
    const idsOf = (some: typeof rows) => some.flatMap((row) => text(row.id) ?? [])
    const ids = JSON.stringify(idsOf(rows))
    db.db
      .prepare('UPDATE messages SET to_handle = ? WHERE id IN (SELECT value FROM json_each(?))')
      .run(mailbox, ids)
    markUnheldUndelivered(db, ids)
    moveQuestionTakes(db, ids, from, to)
    const held = rows.some((row) => row.read === 0 && row.held === 1)
    return {
      ids: idsOf(rows),
      reachedOld: idsOf(rows.filter((row) => row.read !== 0 || row.held === 1)),
      heldIn: held
        ? mailboxes.filter((old) => db.structuredMailSends.hasStructuredMailSend(old))
        : []
    }
  })
}

/** Requests the new Chat can't answer go back to the replaced one, for `dropReplacedChatMail` to end. */
function giveBackRequests(
  db: OrchestrationDb,
  { replaced, next }: Pick<CarriedBotRequests, 'replaced' | 'next'>,
  requestIds: readonly string[]
): void {
  const ids = JSON.stringify(requestIds)
  db.db
    .prepare(
      `UPDATE messages SET to_handle = ?1
       WHERE id IN (SELECT value FROM json_each(?2)) AND to_handle = ?3
         AND id IN (SELECT message_id FROM open_bot_requests)`
    )
    .run(formatOrcaSessionAddress(replaced), ids, formatOrcaSessionAddress(next))
  moveQuestionTakes(db, ids, [next], replaced)
}

/** Once the old Chat's cards have settled: one its agent took whole is read now, one it was still
 *  holding is the new Chat's to be sent, and one a card could not let go of goes back. */
function settleMovedRequests(
  db: OrchestrationDb,
  chats: Pick<CarriedBotRequests, 'replaced' | 'next'>,
  from: readonly OrcaSessionId[],
  { ids: moved, heldIn }: MovedBotRequests,
  canRetry: boolean
): 'retry' | 'settled' {
  const ids = JSON.stringify(moved)
  return inOneWrite(db, () => {
    const stuck = db.db
      .prepare(STILL_HELD_SQL)
      .all(ids, JSON.stringify(heldIn), formatOrcaSessionAddress(chats.next))
    if (canRetry && stuck.length) {
      return 'retry'
    }
    moveQuestionTakes(db, ids, from, chats.next)
    giveBackRequests(
      db,
      chats,
      stuck.flatMap((row) => text(row.id) ?? [])
    )
    markUnheldUndelivered(db, ids)
    return 'settled'
  })
}

function readCarriedRequests(
  db: OrchestrationDb,
  next: OrcaSessionId,
  { ids, reachedOld }: MovedBotRequests
): Pick<CarriedBotRequests, 'read' | 'unreadTypes'> {
  const rows = db.db
    .prepare(CARRIED_REQUESTS_SQL)
    .all(JSON.stringify(ids), formatOrcaSessionAddress(next))
  const known = new Set(reachedOld)
  return {
    // One the new Chat already read by itself needs no telling.
    read: rows.flatMap((row) => {
      const id = text(row.id)
      const purpose = text(row.purpose)
      return row.read !== 0 && id && purpose && known.has(id)
        ? [{ id, purpose, sender: text(row.sender), subject: clipTitle(text(row.subject)) }]
        : []
    }),
    unreadTypes: [...new Set(rows.flatMap((row) => (row.read === 0 ? (text(row.type) ?? []) : [])))]
  }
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
  const more = read.length > LISTED ? ` (+${read.length - LISTED} more)` : ''
  return `Incoming requests you already read there and haven't answered: ${shown}${more}. They are not sent again: read them in full with \`orca orchestration inbox --terminal ${mailbox} --full\`. They may already be done, so check before redoing any; answer each with \`orca orchestration reply --id <msg> --body '<answer>'\`.`
}

/** Call before the replaced Chat's Runs move, while they still name it. Requests that could not move
 *  stay for `dropReplacedChatMail` to end. */
export async function carryOpenBotRequests(
  runtime: OrcaRuntimeService,
  botId: string,
  replacedSessionId: string,
  nextSessionId: string
): Promise<CarriedBotRequests | null> {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db || !isOrcaSessionId(replacedSessionId) || !isOrcaSessionId(nextSessionId)) {
    return null
  }
  const from = [...new Set([canonicalOrcaSessionId(replacedSessionId), replacedSessionId])]
  const chats = { replaced: replacedSessionId, next: canonicalOrcaSessionId(nextSessionId) }
  let moved: MovedBotRequests | null
  try {
    moved = moveOpenRequests(db, botId, from, chats.next)
  } catch (error) {
    console.warn('[bots] could not move open requests to the new Home Chat', error)
    return null
  }
  if (!moved) {
    return null
  }
  if (moved.heldIn.length > 0) {
    try {
      // Retry a transient journal miss once before dropping work, never a slow settlement.
      const retryUntil = performance.now() + CARD_RETRY_WINDOW_MS
      for (let pass = 0; pass < 2; pass++) {
        try {
          await runtime.parts.mail.structuredSessionMail.settleMoved(moved.heldIn)
        } catch (error) {
          console.warn("[bots] could not check the replaced Home Chat's request cards", error)
        }
        const canRetry = pass === 0 && performance.now() < retryUntil
        if (settleMovedRequests(db, chats, from, moved, canRetry) === 'settled') {
          break
        }
      }
    } catch (error) {
      console.warn("[bots] could not settle the replaced Home Chat's request cards", error)
    }
  }
  return { ...chats, ...readCarriedRequests(db, chats.next, moved) }
}

/** Has the new Chat sent the unread ones. `listedRead`: its handover notice, which lists the read
 *  ones, was posted; without it nothing tells it of them, so their senders are told instead. */
export function deliverCarriedRequests(
  runtime: OrcaRuntimeService,
  carried: CarriedBotRequests,
  listedRead: boolean
): void {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (db && !listedRead && carried.read.length > 0) {
    try {
      inOneWrite(db, () =>
        giveBackRequests(
          db,
          carried,
          carried.read.map(({ id }) => id)
        )
      )
    } catch (error) {
      console.warn('[bots] could not return open requests to the replaced Home Chat', error)
    }
  }
  for (const type of carried.unreadTypes) {
    runtime.parts.mail.notifyMessageArrived(formatOrcaSessionAddress(carried.next), type)
  }
}
