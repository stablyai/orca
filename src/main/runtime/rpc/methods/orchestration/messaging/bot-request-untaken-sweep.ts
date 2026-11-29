// A bot request delivered to a chat that hasn't taken it, with nothing running there for it, tells its
// sender once that it waits and why. The word is never the request's end: the request still ends as it
// would have, and its answer still comes back.

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { liveLineageSession } from '../../../../orchestration/mailbox/questions/question-party-facts'
import { readStructuredMailStallFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  chatMailHold,
  describeMailboxDeliveryHold,
  type ChatMailAdmitFacts
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { pausedBotChatHoldsMail } from '../../../../../bots/bot-paused-mail'
import { botRequestRecord } from './bot-request-record'
import { ensureSenderRecords, tellSenderPending } from './bot-request-sender-notice'

/** How often the sweep looks: a stuck request is noticed within this after it turns untaken. */
export const BOT_REQUEST_UNTAKEN_SWEEP_MS = 5 * 60_000
/** At most this many requests are looked at per pass; the rest wait for the next. */
const SWEEP_LIMIT = 50

/** Unread questions and handoffs to a chat, untaken 15 minutes to a day, since the sweep began.
 *  Only mail the chat's lane still owes (a live send) or never offered counts: a pointer handover
 *  leaves the mail unread with no send, and its agent may already have it. Repeats the partial
 *  index's own predicate (read = 0, current delivery) so the planner can use it. */
const UNTAKEN_SQL = `SELECT m.id FROM messages m
  JOIN bot_requests r ON r.message_id = m.id
  WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND r.purpose IN ('question', 'handoff')
    AND json_extract(r.record, '$.group') IS NULL
    AND r.created_at <= datetime('now', '-15 minutes')
    AND r.created_at >= MAX(datetime('now', '-24 hours'), datetime(?))
    AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = m.id)
    AND (m.delivered_at IS NULL
         OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id))
  ORDER BY m.sequence
  LIMIT ${SWEEP_LIMIT}`

export function selectUntakenBotRequests(db: OrchestrationDb, since: string): string[] {
  return db.db
    .prepare(UNTAKEN_SQL)
    .all(since)
    .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
}

/** What a pass reads of a chat; real readers unless a test supplies them. */
export type UntakenSweepReads = {
  paused: (sessionId: string) => boolean
  facts: (sessionId: string) => Promise<{ admit: ChatMailAdmitFacts; working: boolean } | null>
}

const QUEUED_PREFIX = 'Queued. '

/** Why the chat holds it, in the words a send's receipt uses; undefined when nothing holds it. */
function holdWords(bot: string, admit: ChatMailAdmitFacts): string | undefined {
  const hold = chatMailHold(admit)
  if (!hold) {
    return undefined
  }
  const words = describeMailboxDeliveryHold(bot, hold)
  return words.startsWith(QUEUED_PREFIX) ? words.slice(QUEUED_PREFIX.length) : words
}

/** One pass: each untaken request whose chat runs nothing for it gets its one pending word. */
export async function sweepUntakenBotRequests(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  since: string,
  reads: UntakenSweepReads
): Promise<void> {
  for (const id of selectUntakenBotRequests(db, since)) {
    const message = db.getMessageById(id)
    const record = botRequestRecord(db, id)
    const root = parseOrcaSessionAddress(message?.to_handle)
    // Only a chat's own mailbox is read here; a Run's or a Task's has its own owner to ask.
    if (!message || !record || !root) {
      continue
    }
    const sessionId = liveLineageSession(root)
    // A paused bot's chats hold all mail; pausing already told the senders.
    if (reads.paused(sessionId)) {
      continue
    }
    const facts = await reads.facts(sessionId)
    // Busy with a turn, or starting one: the request waits its turn, as any queued mail does.
    if (facts?.working) {
      continue
    }
    await ensureSenderRecords(runtime, [message])
    const hold = facts ? holdWords(record.toBotName, facts.admit) : undefined
    tellSenderPending(runtime, db, message, { kind: 'untaken', ...(hold ? { hold } : {}) })
  }
}

/** Sweeps every few minutes while `db` is the runtime's; the timer never keeps the process alive. */
export function startBotRequestUntakenSweep(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean,
  reads: UntakenSweepReads = {
    paused: (sessionId) => pausedBotChatHoldsMail(runtime, sessionId),
    facts: readStructuredMailStallFacts
  }
): () => void {
  // In SQLite's own time format, so the window compares like for like.
  const now = db.db.prepare("SELECT datetime('now') AS now").get()?.now
  const since = typeof now === 'string' ? now : new Date().toISOString()
  let running = false
  const timer = setInterval(() => {
    if (!isCurrent()) {
      clearInterval(timer)
      return
    }
    if (running) {
      return
    }
    running = true
    void sweepUntakenBotRequests(runtime, db, since, reads)
      .catch((error: unknown) => console.warn('[bots] could not check untaken requests', error))
      .finally(() => {
        running = false
      })
  }, BOT_REQUEST_UNTAKEN_SWEEP_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
