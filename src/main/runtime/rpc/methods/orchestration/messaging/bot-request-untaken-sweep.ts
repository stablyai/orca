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
import type { BotRequestPendingWhy } from '../../../../../bots/bot-request-pending-view'
import {
  LANE_OWED_SQL,
  PENDING_WORD_SCOPE_SQL,
  owedPendingNoticeWhy,
  pruneOwedPendingNotices
} from '../../../../orchestration/db/bot-requests/bot-request-pending-notices'
import { botRequestRecord } from './bot-request-record'
import { ensureSenderRecords, tellSenderPending } from './bot-request-sender-notice'
import {
  BOT_REQUEST_UNTAKEN_AFTER_MS,
  registerUntakenBotRequestSweep,
  unregisterUntakenBotRequestSweep,
  wakeUntakenBotRequestSweep
} from './bot-request-untaken-wake'

/** A request still open while its chat works is looked at again after this, doubling to the cap. */
const RECHECK_FIRST_MS = 5 * 60_000
const RECHECK_MAX_MS = 60 * 60_000
/** The first look after start, once restored chats have had a moment to attach. */
export const UNTAKEN_START_LOOK_MS = 60_000

/** Open questions and handoffs to a chat's own mailbox with no outcome and no pending word yet,
 *  in pending words' scope: nothing sent before this database first had them is ever told, and
 *  nothing since ages out, however long Orca was down or asleep. A request leaves this set once it
 *  is told, read, ended, or no longer owed by its chat's lane. Repeats the partial index's own
 *  predicate (read = 0, current delivery) so the planner can use it; GLOB, unlike LIKE, is an exact
 *  prefix the index can seek. No ORDER BY: the set is read whole, in the index's own order. */
export const OPEN_REQUESTS_SQL = `SELECT m.id AS id,
    CAST((julianday(r.created_at) - julianday('now')) * 86400000 AS INTEGER)
      + ${BOT_REQUEST_UNTAKEN_AFTER_MS} AS due_in,
    EXISTS (SELECT 1 FROM bot_request_pending_owed w WHERE w.message_id = m.id) AS decided
  FROM messages m
  JOIN bot_requests r ON r.message_id = m.id
  WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
    AND m.to_handle GLOB 'orca_session_id:*'
    AND ${PENDING_WORD_SCOPE_SQL}
    AND r.purpose IN ('question', 'handoff')
    AND json_extract(r.record, '$.group') IS NULL
    AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = m.id)
    AND ${LANE_OWED_SQL}`

/** Every open request, read once: those due now (untaken, or with a word already decided), and
 *  how long until the next of the rest turns untaken (null when none is waiting to). */
export function readOpenBotRequests(db: OrchestrationDb): {
  due: string[]
  nextDueInMs: number | null
} {
  const due: string[] = []
  let nextDueInMs: number | null = null
  for (const row of db.db.prepare(OPEN_REQUESTS_SQL).all()) {
    if (typeof row.id !== 'string' || typeof row.due_in !== 'number') {
      continue
    }
    if (row.decided === 1 || row.due_in <= 0) {
      due.push(row.id)
    } else {
      nextDueInMs = nextDueInMs === null ? row.due_in : Math.min(nextDueInMs, row.due_in)
    }
  }
  return { due, nextDueInMs }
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

/** One pass over the open requests read once: each untaken request whose chat runs nothing for it
 *  gets its one pending word. Returns how many are still open for a later look: their chat works or can't be
 *  read now, their sender isn't verified yet, or looking at them failed. A request passed over, or
 *  one that fails, never hides later ones. Each chat is read once per pass. `live` is false once
 *  its sweep stopped or `db` was replaced: a pass still in flight then tells no one. */
export async function sweepUntakenBotRequests(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  reads: UntakenSweepReads,
  open: { due: readonly string[] } = readOpenBotRequests(db),
  live: () => boolean = () => true
): Promise<number> {
  pruneOwedPendingNotices(db)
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
  for (const id of open.due) {
    // A sweep stopped, or its database replaced, reads nothing more.
    if (!live()) {
      break
    }
    try {
      waiting += await lookAtRequest(runtime, db, passReads, reads, id, live)
    } catch (error) {
      console.warn('[bots] could not check an untaken request', error)
      waiting += 1
    }
  }
  return waiting
}

/** 1 when the request is still open for a later look, else 0. */
async function lookAtRequest(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  reads: UntakenSweepReads,
  fresh: UntakenSweepReads,
  id: string,
  live: () => boolean
): Promise<number> {
  const message = db.getMessageById(id)
  const record = botRequestRecord(db, id)
  const root = parseOrcaSessionAddress(message?.to_handle)
  if (!message || !record || !root) {
    return 0
  }
  const sessionId = liveLineageSession(root)
  // A word already decided (a Retry card's) is given as it was decided, whatever the chat does now.
  let why: BotRequestPendingWhy | null = decidedWhy(db, id)
  const decided = why !== null
  // A paused bot's chats hold all mail, and pausing already told the senders; resuming wakes the
  // sweep. A decided word still waits to be given, so it keeps a later look armed meanwhile.
  if (reads.paused(sessionId)) {
    return decided ? 1 : 0
  }
  if (!why) {
    why = untakenWhy(record.toBotName, await reads.facts(sessionId))
    if (!why) {
      return 1
    }
  }
  if (!live()) {
    return 0
  }
  await ensureSenderRecords(runtime, [message])
  if (!live()) {
    return 0
  }
  // The pass's read of the chat may be stale by now (a prompt answered, a turn begun): read it
  // again right before the word, and keep the request for a later look if it no longer waits.
  if (!decided) {
    why = untakenWhy(record.toBotName, await fresh.facts(sessionId))
    if (!why) {
      return 1
    }
  }
  // Checked again after the awaits, with nothing awaited between here and the word's claim: a sweep
  // stopped meanwhile tells no one, and a pause saved meanwhile holds the word as the first check does.
  if (!live()) {
    return 0
  }
  if (reads.paused(sessionId)) {
    return decided ? 1 : 0
  }
  return tellSenderPending(runtime, db, message, why) === 'unverified' ? 1 : 0
}

/** The untaken word for a chat as read, or null to look again later: busy with a turn or starting
 *  one, or unreadable right now. A turn stopped at a prompt waits on a person, so its mail is
 *  untaken until someone answers it. The word's own write checks again that the request is still
 *  unread, owed and open. */
function untakenWhy(
  bot: string,
  facts: Awaited<ReturnType<UntakenSweepReads['facts']>>
): BotRequestPendingWhy | null {
  if (!facts || (facts.working && !(facts.admit.attached && facts.admit.behindPrompt))) {
    return null
  }
  const hold = holdWords(bot, facts.admit)
  return { kind: 'untaken', ...(hold ? { hold } : {}) }
}

/** The not-started word saved for a request whose sender couldn't be told when it was decided. */
function decidedWhy(db: OrchestrationDb, id: string): BotRequestPendingWhy | null {
  const saved = owedPendingNoticeWhy(db, id)
  if (!saved) {
    return null
  }
  try {
    const why: unknown = JSON.parse(saved)
    if (
      why &&
      typeof why === 'object' &&
      'kind' in why &&
      why.kind === 'not-started' &&
      'card' in why &&
      typeof why.card === 'boolean'
    ) {
      const reason = 'reason' in why && typeof why.reason === 'string' ? why.reason : undefined
      return { kind: 'not-started', card: why.card, ...(reason ? { reason } : {}) }
    }
  } catch {
    // A word this build can't read is worded afresh.
  }
  return null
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
    let next: number | null = null
    let readAt = Date.now()
    try {
      // One read of the open requests serves the pass and its next due time.
      readAt = Date.now()
      const open = readOpenBotRequests(db)
      next = open.nextDueInMs
      waiting = await sweepUntakenBotRequests(
        runtime,
        db,
        reads,
        open,
        () => !stopped && isCurrent()
      )
    } catch (error) {
      // A failed pass, or a read that failed (a database closing under shutdown stops at the next
      // wake), is looked at again, like a chat that couldn't be read.
      console.warn('[bots] could not check untaken requests', error)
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
    if (next !== null) {
      // Due from when it was read, not from when a long pass ended; never sooner than a second.
      wake(Math.max(1_000, next + 1_000 - (Date.now() - readAt)))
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
