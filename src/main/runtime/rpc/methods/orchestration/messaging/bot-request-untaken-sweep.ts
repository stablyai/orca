// A bot request delivered to a chat that hasn't taken it, with nothing running there for it, tells its
// sender once that it waits and why. The word is never the request's end: the request still ends as it
// would have, and its answer still comes back.

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { liveLineageSession } from '../../../../orchestration/mailbox/questions/question-party-facts'
import {
  readStructuredMailAdmitFacts,
  readStructuredSessionWorking
} from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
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
  registerUntakenBotRequestSweep,
  unregisterUntakenBotRequestSweep,
  wakeUntakenBotRequestSweep
} from './bot-request-untaken-wake'

/** Requests are read this many at a time; a pass reads every page. */
const SWEEP_PAGE = 50
/** A request still open while its chat works is looked at again after this, doubling to the cap. */
const RECHECK_FIRST_MS = 5 * 60_000
const RECHECK_MAX_MS = 60 * 60_000
/** The first look after start, once restored chats have had a moment to attach. */
export const UNTAKEN_START_LOOK_MS = 60_000

/** Open questions and handoffs to a chat's own mailbox, sent within the last day (a restart keeps
 *  looking at those sent before it), with no outcome and no pending word yet. Only mail the chat's
 *  lane still owes (a live send) or never offered counts: a pointer handover leaves the mail unread
 *  with no send, and its agent may already have it. Repeats the partial index's own predicate
 *  (read = 0, current delivery) so the planner can use it. */
const OPEN_REQUESTS = `FROM messages m
  JOIN bot_requests r ON r.message_id = m.id
  WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND m.to_handle LIKE 'orca_session_id:%'
    AND r.purpose IN ('question', 'handoff')
    AND json_extract(r.record, '$.group') IS NULL
    AND r.created_at >= datetime('now', '-24 hours')
    AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = m.id)
    AND (m.delivered_at IS NULL
         OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id))`

/** One page of open requests already untaken, after `afterSequence`. */
const UNTAKEN_SQL = `SELECT m.id, m.sequence ${OPEN_REQUESTS}
    AND r.created_at <= datetime('now', '-15 minutes')
    AND m.sequence > ?
  ORDER BY m.sequence
  LIMIT ${SWEEP_PAGE}`

/** Milliseconds until the next open request turns untaken; null when none is waiting to. */
const NEXT_DUE_SQL = `SELECT CAST(
    (julianday(MIN(r.created_at)) - julianday('now')) * 86400000 AS INTEGER
  ) + ${BOT_REQUEST_UNTAKEN_AFTER_MS} AS due_in ${OPEN_REQUESTS}
    AND r.created_at > datetime('now', '-15 minutes')`

export function nextUntakenDueInMs(db: OrchestrationDb): number | null {
  const dueIn = db.db.prepare(NEXT_DUE_SQL).get()?.due_in
  return typeof dueIn === 'number' ? Math.max(0, dueIn) : null
}

/** One page of untaken request ids after `afterSequence`, with the last sequence read. */
export function selectUntakenBotRequests(
  db: OrchestrationDb,
  afterSequence = 0
): { ids: string[]; last: number | null; full: boolean } {
  const rows = db.db.prepare(UNTAKEN_SQL).all(afterSequence)
  const ids = rows.flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
  const last = rows.at(-1)?.sequence
  return { ids, last: typeof last === 'number' ? last : null, full: rows.length === SWEEP_PAGE }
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

/** One pass over every page: each untaken request whose chat runs nothing for it gets its one
 *  pending word. Returns how many are still open for a later look: their chat works or can't be
 *  read now, their sender isn't verified yet, or looking at them failed. A request passed over, or
 *  one that fails, never hides later ones. Each chat is read once per pass. */
export async function sweepUntakenBotRequests(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  reads: UntakenSweepReads
): Promise<number> {
  const chats = new Map<string, ReturnType<UntakenSweepReads['facts']>>()
  const passReads: UntakenSweepReads = {
    paused: reads.paused,
    facts: (sessionId) => {
      let facts = chats.get(sessionId)
      if (!facts) {
        facts = reads.facts(sessionId)
        chats.set(sessionId, facts)
      }
      return facts
    }
  }
  let waiting = 0
  let after = 0
  for (;;) {
    const page = selectUntakenBotRequests(db, after)
    for (const id of page.ids) {
      try {
        waiting += await lookAtRequest(runtime, db, passReads, id)
      } catch (error) {
        console.warn('[bots] could not check an untaken request', error)
        waiting += 1
      }
    }
    if (!page.full || page.last === null) {
      return waiting
    }
    after = page.last
  }
}

/** 1 when the request is still open for a later look, else 0. */
async function lookAtRequest(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  reads: UntakenSweepReads,
  id: string
): Promise<number> {
  const message = db.getMessageById(id)
  const record = botRequestRecord(db, id)
  const root = parseOrcaSessionAddress(message?.to_handle)
  if (!message || !record || !root) {
    return 0
  }
  const sessionId = liveLineageSession(root)
  // A paused bot's chats hold all mail; pausing already told the senders.
  if (reads.paused(sessionId)) {
    return 0
  }
  const facts = await reads.facts(sessionId)
  // Busy with a turn or starting one, or unreadable right now: look again later. The word's own
  // write checks again that the request is still unread, owed and open.
  if (!facts || facts.working) {
    return 1
  }
  await ensureSenderRecords(runtime, [message])
  const hold = holdWords(record.toBotName, facts.admit)
  const told = tellSenderPending(runtime, db, message, {
    kind: 'untaken',
    ...(hold ? { hold } : {})
  })
  return told === 'unverified' ? 1 : 0
}

/** A chat's admission facts and whether it works now; null when either can't be read. The word's
 *  own write rechecks the request, so the two reads need not be one snapshot. */
async function readChatStallFacts(
  sessionId: string
): Promise<{ admit: ChatMailAdmitFacts; working: boolean } | null> {
  const [admit, working] = await Promise.all([
    readStructuredMailAdmitFacts(sessionId),
    readStructuredSessionWorking(sessionId)
  ])
  return admit && working !== null ? { admit, working } : null
}

/** Looks only when a request could have turned untaken: once soon after start (requests sent before
 *  a restart are still looked at), when a send wakes it, at the next request's due time, and again
 *  with a doubling wait while a chat works or a pass fails. With nothing open, nothing is scheduled.
 *  Never keeps the process alive; stops for good once stopped or `db` is no longer the runtime's. */
export function startBotRequestUntakenSweep(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean,
  reads: UntakenSweepReads = {
    paused: (sessionId) => pausedBotChatHoldsMail(runtime, sessionId),
    facts: readChatStallFacts
  }
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let dueAt = Number.POSITIVE_INFINITY
  let running = false
  let stopped = false
  let recheckMs = RECHECK_FIRST_MS
  const stop = (): void => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
    }
    timer = null
    unregisterUntakenBotRequestSweep(runtime, sendWake)
  }
  function wake(inMs: number): void {
    if (stopped) {
      return
    }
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
    if (stopped || !isCurrent()) {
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
      waiting = await sweepUntakenBotRequests(runtime, db, reads)
    } catch (error) {
      console.warn('[bots] could not check untaken requests', error)
      // A failed pass is looked at again, like a chat that couldn't be read.
      waiting = 1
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
      const next = nextUntakenDueInMs(db)
      if (next !== null) {
        wake(next + 1_000)
      }
    } catch {
      // A database closing under shutdown has nothing left to look at.
    }
  }
  // A send's wake reaching this sweep after its database was replaced goes on to the sweep that
  // replaced it, or waits for it to start, so it is never lost with this one.
  function sendWake(inMs: number): void {
    if (!stopped && !isCurrent()) {
      stop()
      wakeUntakenBotRequestSweep(runtime, inMs)
      return
    }
    wake(inMs)
  }
  registerUntakenBotRequestSweep(runtime, sendWake)
  // Requests a restart left open are looked at too, not only those sent from now on.
  wake(UNTAKEN_START_LOOK_MS)
  return stop
}
