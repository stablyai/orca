// Whether an agent question's asker is owed a notice now: its taker stopped without answering, no
// delivery would wake that taker, and no worker started `--for` the question still runs. Each fact
// that can't be read counts toward telling, so a question is never held silently; at worst the
// asker hears once and the answer still lands later.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { outgoingLocalBotRequestHold } from '../../db/bot-requests/bot-request-open-holds'
import { selectOrchestrationPointerBatch } from '../terminal-pointer/mailbox-pointer-eligibility'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../addressing/session-lineage/structured-session-lineage'

function defaultLiveSession(root: string): string {
  const running = resolveLineageRunningSession(readAgentSessionRecordStore(), root)
  return running.kind === 'here' ? running.sessionId : root
}

/** What a decision reads about a party (a taker key, or a linked worker's), read fresh by the caller. */
export type QuestionPartyFacts = {
  /** Its lead turn runs, or owes a queued send, with no person asked. Unreadable → false. */
  running(party: string): boolean
  /** The mailboxes a delivery pass would hand this party mail from now; none when it can't attach. */
  mailboxes(party: string): readonly string[]
  /** A delivery pass is handing this mailbox's mail to the party right now (in memory, ended in a
   *  `finally`), so no durable row can hold a question after its handover settled or failed. */
  handingOver(party: string, mailbox: string): boolean
  /** The taker key of a Dispatch's worker; null while it has none yet. */
  dispatchParty(dispatchId: string): string | null
}

export type QuestionKind = 'worker-ask' | 'remote-ask' | 'bot'
export type QuestionNotice = { messageId: string; taker: string; kind: QuestionKind }
export type AwaitingQuestionEntry = {
  messageId: string
  kind: QuestionKind
  sequence: number | null
  isHandoff?: boolean
}

/** The question tables, worker asks first: telling one can wake a worker started for another. */
const QUESTION_TABLE: Record<QuestionKind, string> = {
  'worker-ask': 'question_threads',
  'remote-ask': 'remote_owned_questions',
  bot: 'bot_requests'
}
const QUESTION_KINDS: readonly QuestionKind[] = ['worker-ask', 'remote-ask', 'bot']

/** Writes the notice and the question's outcome, inside the decision's transaction. 'unverified'
 *  leaves the question awaiting: its asker can't be resolved yet, so a later edge tries again.
 *  'sending': the notice goes to a paired computer, which records the outcome once it lands. */
export type QuestionNoticeWriter = (notice: QuestionNotice) => 'told' | 'unverified' | 'sending'

// Takers that never run again: a caller with no agent behind it, or a drop.
const NEVER_RUNS = /^(shell|reply|orca|dropped:.*)$/

function wakePending(db: OrchestrationDb, facts: QuestionPartyFacts, party: string): boolean {
  return facts.mailboxes(party).some(
    (mailboxHandle) =>
      facts.handingOver(party, mailboxHandle) ||
      selectOrchestrationPointerBatch({
        db,
        mailboxHandle,
        waiters: undefined,
        reservedTypes: new Set(['heartbeat'])
      }).messages.length > 0
  )
}

function busy(db: OrchestrationDb, facts: QuestionPartyFacts, party: string): boolean {
  return !NEVER_RUNS.test(party) && (facts.running(party) || wakePending(db, facts, party))
}

/** The open Dispatches started `--for` this question, and every open helper below them. */
export function linkedDispatches(db: OrchestrationDb, messageId: string): string[] {
  return db.db
    .prepare(
      `WITH RECURSIVE linked(id) AS (
         SELECT id FROM dispatch_contexts WHERE for_message_id = ?
         UNION SELECT d.id FROM dispatch_contexts d JOIN linked l ON d.creator_dispatch_id = l.id
       )
       SELECT d.id FROM dispatch_contexts d JOIN linked l ON d.id = l.id
       WHERE d.status IN ('pending', 'dispatched')`
    )
    .all(messageId)
    .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))
}

function linkedWorking(db: OrchestrationDb, facts: QuestionPartyFacts, messageId: string): boolean {
  return linkedDispatches(db, messageId).some((dispatchId) => {
    const party = facts.dispatchParty(dispatchId)
    // A worker still starting has no turn to observe yet; its start settles through E5.
    return (
      !party || db.getWorkerDispatch(dispatchId)?.state === 'starting' || busy(db, facts, party)
    )
  })
}

/** Open Dispatches created by a chat session (root or live `/clear` successor) and their active
 *  helper subtrees, bounded to newest 50 direct dispatches per session to match settleBotRequests. */
export function activeSessionDispatches(
  db: OrchestrationDb,
  taker: string,
  liveSession: (root: string) => string = defaultLiveSession
): string[] {
  if (!taker.startsWith('session:')) {
    return []
  }
  const root = taker.slice('session:'.length)
  const live = liveSession(root)
  const sessionIds = live !== root ? [root, live] : [root]
  const stmt = db.db.prepare(
    `WITH RECURSIVE owned(id) AS (
       SELECT id FROM (
         SELECT id, status FROM dispatch_contexts INDEXED BY idx_dispatch_creator_orca_session_id
          WHERE creator_orca_session_id = ?
          ORDER BY rowid DESC
          LIMIT 50
       ) WHERE status IN ('pending', 'dispatched')
       UNION
       SELECT d.id FROM dispatch_contexts d
        JOIN owned o ON d.creator_dispatch_id = o.id
       WHERE d.status IN ('pending', 'dispatched')
     )
     SELECT id FROM owned`
  )
  const seen = new Set<string>()
  const out: string[] = []
  for (const sessionId of sessionIds) {
    for (const { id } of stmt.all(sessionId)) {
      if (typeof id === 'string' && !seen.has(id)) {
        seen.add(id)
        out.push(id)
      }
    }
  }
  return out
}

/** The root chat session that created `dispatchId` or its ancestor dispatch chain, if any. */
export function rootCreatorSessionOfDispatch(
  db: OrchestrationDb,
  dispatchId: string
): string | null {
  const seen = new Set<string>()
  let cur: string | null = dispatchId
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const row = db.getDispatchContextById(cur)
    if (!row) {
      return null
    }
    if (!row.creator_dispatch_id) {
      return row.creator_orca_session_id ?? null
    }
    cur = row.creator_dispatch_id
  }
  return null
}

function sessionDispatchWorking(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  taker: string,
  preloaded?: readonly string[]
): boolean {
  return (preloaded ?? activeSessionDispatches(db, taker)).some((dispatchId) => {
    const party = facts.dispatchParty(dispatchId)
    return (
      !party || db.getWorkerDispatch(dispatchId)?.state === 'starting' || busy(db, facts, party)
    )
  })
}

function sequenceBounds(entries: readonly AwaitingQuestionEntry[]): [number, number] | null {
  let min: number | null = null
  let max: number | null = null
  for (const { sequence } of entries) {
    if (sequence !== null) {
      min = min === null || sequence < min ? sequence : min
      max = max === null || sequence > max ? sequence : max
    }
  }
  return min !== null && max !== null ? [min, max] : null
}

/** Questions this taker holds whose asker may still be owed a notice, worker asks first. */
export function awaitingQuestions(db: OrchestrationDb, taker: string): AwaitingQuestionEntry[] {
  return QUESTION_KINDS.flatMap((kind) => {
    const extra = kind === 'bot' ? ', q.purpose' : ''
    return db.db
      .prepare(
        `SELECT q.message_id, m.sequence${extra}
           FROM ${QUESTION_TABLE[kind]} q
           LEFT JOIN messages m ON m.id = q.message_id
          WHERE q.awaiting = 1 AND q.taken_by = ?`
      )
      .all(taker)
      .flatMap(({ message_id, sequence, purpose }) =>
        typeof message_id === 'string'
          ? [
              {
                messageId: message_id,
                kind,
                sequence: typeof sequence === 'number' ? sequence : null,
                ...(kind === 'bot' && purpose === 'handoff' ? { isHandoff: true } : {})
              }
            ]
          : []
      )
  })
}

/** Every taker still holding a question whose asker may be owed a notice. */
export function awaitingTakers(db: OrchestrationDb): string[] {
  return db.db
    .prepare(
      `SELECT taken_by FROM question_threads WHERE awaiting = 1
       UNION SELECT taken_by FROM remote_owned_questions WHERE awaiting = 1
       UNION SELECT taken_by FROM bot_requests WHERE awaiting = 1`
    )
    .all()
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** The takers holding a question a worker on this paired computer asked, still awaiting. */
export function remoteAskTakers(db: OrchestrationDb, environmentId: string): string[] {
  return db.db
    .prepare(
      `SELECT DISTINCT taken_by FROM remote_owned_questions
       WHERE awaiting = 1 AND environment_id = ?`
    )
    .all(environmentId)
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** The takers whose questions this Dispatch, or a Dispatch above it, was started for. */
export function takersLinkedTo(db: OrchestrationDb, dispatchId: string): string[] {
  return db.db
    .prepare(
      `WITH RECURSIVE up(id, creator, for_id) AS (
         SELECT id, creator_dispatch_id, for_message_id FROM dispatch_contexts WHERE id = ?
         UNION SELECT d.id, d.creator_dispatch_id, d.for_message_id
         FROM dispatch_contexts d JOIN up ON d.id = up.creator
       )
       SELECT b.taken_by FROM up JOIN bot_requests b ON b.message_id = up.for_id
       WHERE b.awaiting = 1
       UNION SELECT q.taken_by FROM up JOIN question_threads q ON q.message_id = up.for_id
       WHERE q.awaiting = 1
       UNION SELECT r.taken_by FROM up JOIN remote_owned_questions r ON r.message_id = up.for_id
       WHERE r.awaiting = 1`
    )
    .all(dispatchId)
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** Reconciles `candidates` for `taker`, returning told notices and entries still awaiting. */
export function reconcileQuestionBatch(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  write: QuestionNoticeWriter,
  taker: string,
  candidates: readonly AwaitingQuestionEntry[],
  preloadedSessionDispatches?: readonly string[]
): { told: QuestionNotice[]; remaining: AwaitingQuestionEntry[] } {
  if (candidates.length === 0 || busy(db, facts, taker)) {
    return { told: [], remaining: [...candidates] }
  }
  const sessionId = taker.startsWith('session:') ? taker.slice('session:'.length) : null
  const bounds = sessionId ? sequenceBounds(candidates) : null
  const liveMailboxes = facts.mailboxes(taker)
  // Unread child replies only hold when the chat still attaches to its mailboxes (never after delete).
  const outerHoldSeq =
    sessionId && bounds
      ? liveMailboxes.length > 0
        ? outgoingLocalBotRequestHold(db, sessionId, bounds[0], bounds[1], liveMailboxes).holdSeq
        : db.latestOpenOutgoingLocalBotRequestSequence(sessionId)
      : null
  const outerSessionDispatch =
    candidates.some((entry) => entry.isHandoff) &&
    sessionDispatchWorking(db, facts, taker, preloadedSessionDispatches)
  const told: QuestionNotice[] = []
  const remaining: AwaitingQuestionEntry[] = []
  for (const entry of candidates) {
    const { messageId, kind, sequence, isHandoff } = entry
    if (
      (isHandoff && outerSessionDispatch) ||
      (outerHoldSeq !== null && sequence !== null && sequence < outerHoldSeq)
    ) {
      remaining.push(entry)
      continue
    }
    const table = QUESTION_TABLE[kind]
    let status: 'told' | 'held' | 'already-settled' = 'held'
    const notice = runLifecycleWriteTransaction(db.db, 'agent_question_notice', () => {
      // Decided again inside the write, so a commit that raced the reads above is seen; a worker
      // ask told just before can have woken the worker started for this one.
      // Per-candidate check uses only the O(log N) open-child index; unread replies were checked once above.
      const currentOpenSeq =
        sessionId && sequence !== null
          ? db.latestOpenOutgoingLocalBotRequestSequence(sessionId)
          : null
      if (
        busy(db, facts, taker) ||
        linkedWorking(db, facts, messageId) ||
        (currentOpenSeq !== null && sequence !== null && sequence < currentOpenSeq)
      ) {
        return null
      }
      const still = db.db
        .prepare(`SELECT 1 FROM ${table} WHERE message_id = ? AND awaiting = 1`)
        .get(messageId)
      if (!still) {
        status = 'already-settled'
        return null
      }
      const decided: QuestionNotice = { messageId, taker, kind }
      if (write(decided) !== 'told') {
        return null
      }
      // Every outcome writer clears it; a question with no record to tell ends here too.
      db.db.prepare(`UPDATE ${table} SET awaiting = NULL WHERE message_id = ?`).run(messageId)
      status = 'told'
      return decided
    })
    if (notice) {
      told.push(notice)
    } else if (status === 'held') {
      remaining.push(entry)
    }
  }
  return { told, remaining }
}

/** Decides each question `taker` holds, and tells the askers owed a notice now. */
export function reconcileQuestions(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  write: QuestionNoticeWriter,
  taker: string
): QuestionNotice[] {
  return reconcileQuestionBatch(db, facts, write, taker, awaitingQuestions(db, taker)).told
}
