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
import {
  BOT_REQUEST_UNTAKEN_AFTER_MS,
  registerUntakenBotRequestSweep
} from './bot-request-untaken-wake'

/** At most this many requests are looked at per pass; the rest wait for the next. */
const SWEEP_LIMIT = 50
/** A request still open while its chat works is looked at again after this, doubling to the cap. */
const RECHECK_FIRST_MS = 5 * 60_000
const RECHECK_MAX_MS = 60 * 60_000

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

/** Milliseconds until the next open request turns untaken; null when none is waiting to. */
const NEXT_DUE_SQL = `SELECT CAST(
    (julianday(MIN(r.created_at)) - julianday('now')) * 86400000 AS INTEGER
  ) + ${BOT_REQUEST_UNTAKEN_AFTER_MS} AS due_in
  FROM messages m
  JOIN bot_requests r ON r.message_id = m.id
  WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND r.purpose IN ('question', 'handoff')
    AND json_extract(r.record, '$.group') IS NULL
    AND r.created_at > datetime('now', '-15 minutes')
    AND r.created_at >= datetime(?)
    AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = m.id)`

export function nextUntakenDueInMs(db: OrchestrationDb, since: string): number | null {
  const dueIn = db.db.prepare(NEXT_DUE_SQL).get(since)?.due_in
  return typeof dueIn === 'number' ? Math.max(0, dueIn) : null
}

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

/** One pass: each untaken request whose chat runs nothing for it gets its one pending word. Returns
 *  how many are still open for a later look: their chat works, or their sender isn't verified yet. */
export async function sweepUntakenBotRequests(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  since: string,
  reads: UntakenSweepReads
): Promise<number> {
  let waiting = 0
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
      waiting += 1
      continue
    }
    await ensureSenderRecords(runtime, [message])
    const hold = facts ? holdWords(record.toBotName, facts.admit) : undefined
    const told = tellSenderPending(runtime, db, message, {
      kind: 'untaken',
      ...(hold ? { hold } : {})
    })
    if (told === 'unverified') {
      waiting += 1
    }
  }
  return waiting
}

function sqliteNow(db: OrchestrationDb): string {
  const now = db.db.prepare("SELECT datetime('now') AS now").get()?.now
  return typeof now === 'string' ? now : new Date().toISOString()
}

/** Looks only when a request could have turned untaken: a send wakes it for then, each pass sets
 *  the next look from the requests still waiting to turn, and a request whose chat works is looked
 *  at again with a doubling wait. With nothing open, nothing is scheduled. Never keeps the process
 *  alive, and stops once `db` is no longer the runtime's. */
export function startBotRequestUntakenSweep(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean,
  reads: UntakenSweepReads = {
    paused: (sessionId) => pausedBotChatHoldsMail(runtime, sessionId),
    facts: readStructuredMailStallFacts
  },
  // In SQLite's own time format, so the window compares like for like; a test may start earlier.
  since: string = sqliteNow(db)
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let dueAt = Number.POSITIVE_INFINITY
  let running = false
  let recheckMs = RECHECK_FIRST_MS
  const stop = (): void => {
    if (timer) {
      clearTimeout(timer)
    }
    timer = null
    registerUntakenBotRequestSweep(runtime, null)
  }
  const wake = (inMs: number): void => {
    if (!isCurrent()) {
      stop()
      return
    }
    const at = Date.now() + inMs
    // An earlier look already covers this one.
    if (timer && dueAt <= at) {
      return
    }
    if (timer) {
      clearTimeout(timer)
    }
    dueAt = at
    timer = setTimeout(() => void look(), inMs)
    timer.unref?.()
  }
  const look = async (): Promise<void> => {
    timer = null
    dueAt = Number.POSITIVE_INFINITY
    if (!isCurrent()) {
      stop()
      return
    }
    if (running) {
      wake(RECHECK_FIRST_MS)
      return
    }
    running = true
    let waiting = 0
    try {
      waiting = await sweepUntakenBotRequests(runtime, db, since, reads)
    } catch (error) {
      console.warn('[bots] could not check untaken requests', error)
    } finally {
      running = false
    }
    if (waiting > 0) {
      wake(recheckMs)
      recheckMs = Math.min(recheckMs * 2, RECHECK_MAX_MS)
    } else {
      recheckMs = RECHECK_FIRST_MS
    }
    try {
      const next = nextUntakenDueInMs(db, since)
      if (next !== null) {
        wake(next + 1_000)
      }
    } catch {
      // A database closing under shutdown has nothing left to look at.
    }
  }
  registerUntakenBotRequestSweep(runtime, wake)
  return stop
}
