// Whether an agent question's asker is owed a notice now: its taker stopped without answering, no
// delivery would wake that taker, and no worker started `--for` the question still runs. Each fact
// that can't be read counts toward telling; at worst the asker hears once and the answer still lands
// later.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../db/messages/mailbox-routing-page'
import { undeliveredInboxQuery } from '../../db/messages/undelivered-inbox-query'
import {
  selectOrchestrationPointerMessageIds,
  selectOrchestrationPointerSequence
} from '../terminal-pointer/mailbox-pointer-eligibility'
import { isPassive, type PassiveMailFields } from '../structured-mail/structured-mail-coalesce'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { mailTakerKey, sessionMailTaker } from '../../db/messages/mail-taker'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'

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

/** The question tables, worker asks first: telling one can wake a worker started for another. */
const QUESTION_TABLE: Record<QuestionKind, string> = {
  'worker-ask': 'question_threads',
  'remote-ask': 'remote_owned_questions',
  bot: 'bot_requests'
}
const QUESTION_KINDS: readonly QuestionKind[] = ['worker-ask', 'remote-ask', 'bot']

/** Writes the notice and the question's outcome, inside the decision's transaction. 'unverified'
 *  leaves the question awaiting: its asker can't be resolved yet, so a later edge tries again.
 *  'sending': the notice goes to a paired computer, which records the outcome once it lands.
 *  'held': its taker waits on a person and may still answer, so it stays awaiting for its end. */
export type QuestionNoticeWriter = (
  notice: QuestionNotice
) => 'told' | 'unverified' | 'sending' | 'held'

// Takers that never run again: a caller with no agent behind it, or a drop.
const NEVER_RUNS = /^(shell|reply|orca|dropped:.*)$/

const RESERVED_WAKE_TYPES = new Set(['heartbeat'])

type WakeCheckRow = PassiveMailFields & { id: string }

/** Deliverable unread message IDs that would wake a chat mailbox (passive mail parks without waking). */
function selectWakingMessageIds(
  db: OrchestrationDb,
  mailboxHandle: string,
  excludeIds?: readonly string[]
): string[] {
  if (mailboxHandle.startsWith('dispatch:')) {
    return selectOrchestrationPointerMessageIds({
      db,
      mailboxHandle,
      waiters: undefined,
      reservedTypes: RESERVED_WAKE_TYPES,
      excludeIds
    })
  }
  const held = db.getOutstandingMailboxDelivery?.(mailboxHandle)?.messageIds
  const excluded = held?.length
    ? excludeIds?.length
      ? [...held, ...excludeIds]
      : held
    : excludeIds
  const query = undeliveredInboxQuery(mailboxHandle, undefined, {
    excludeTypes: [...RESERVED_WAKE_TYPES],
    excludeIds: excluded,
    limit: ORCHESTRATION_DELIVERY_BATCH_LIMIT
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: columns match WakeCheckRow from messages.
  const rows = db.db
    .prepare(`SELECT id, type, priority, thread_id, reply_to, from_handle ${query.sql}`)
    .all(...query.params) as WakeCheckRow[]
  return rows.filter((row) => !isPassive(db, row)).map((row) => row.id)
}

/** True when any mailbox holds deliverable follow-up mail (and none holds a queued incoming bot
 *  request that would start a new request turn instead of re-settling the prior acting turn). */
export function hasDeliverableFollowUpMail(
  db: OrchestrationDb,
  mailboxes: readonly string[],
  ignoreIds?: readonly string[]
): boolean {
  let hasFollowUp = false
  for (const mailboxHandle of mailboxes) {
    const ids = selectWakingMessageIds(db, mailboxHandle, ignoreIds)
    if (ids.length === 0) {
      continue
    }
    if (ids.some((id) => db.getBotRequest(id) !== undefined)) {
      return false
    }
    hasFollowUp = true
  }
  return hasFollowUp
}

/** True when any mailbox holds deliverable mail besides `ignoreIds`, a queued bot request included. */
export function hasPendingFollowUpMail(
  db: OrchestrationDb,
  mailboxes: readonly string[],
  ignoreIds: readonly string[]
): boolean {
  return mailboxes.some(
    (mailboxHandle) => selectWakingMessageIds(db, mailboxHandle, ignoreIds).length > 0
  )
}

function wakePending(db: OrchestrationDb, facts: QuestionPartyFacts, party: string): boolean {
  const terminal = party.startsWith('terminal:')
  return facts.mailboxes(party).some(
    (mailboxHandle) =>
      facts.handingOver(party, mailboxHandle) ||
      (terminal
        ? selectOrchestrationPointerSequence({
            db,
            mailboxHandle,
            waiters: undefined,
            reservedTypes: RESERVED_WAKE_TYPES
          }) !== undefined
        : selectWakingMessageIds(db, mailboxHandle).length > 0)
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

function mailboxChatParty(db: OrchestrationDb, toHandle: string): string | null {
  if (toHandle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const sessionId = toHandle.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    return sessionId ? mailTakerKey(sessionMailTaker(sessionId)) : null
  }
  if (toHandle.startsWith('run:')) {
    const run = db.getRun(toHandle.slice('run:'.length))
    const sessionId = run ? currentRunCoordinatorOrcaSessionId(run) : null
    return sessionId ? mailTakerKey(sessionMailTaker(sessionId)) : null
  }
  return null
}

function openPassedOn(db: OrchestrationDb, messageId: string): { id: string; toHandle: string }[] {
  return db.db
    .prepare(
      `SELECT f.message_id, m.to_handle
       FROM bot_requests q
       CROSS JOIN open_bot_requests ob
       CROSS JOIN bot_requests f ON f.message_id = ob.message_id
       CROSS JOIN messages m ON m.id = f.message_id
       WHERE q.message_id = ?
         AND f.from_bot_id = q.to_bot_id
         AND f.to_bot_id = q.to_bot_id
         AND (f.taken_by IS NULL OR f.taken_by NOT LIKE 'dropped:%')
         AND json_valid(f.record)
         AND json_extract(f.record, '$.answersRequest') = q.message_id`
    )
    .all(messageId)
    .flatMap(({ message_id, to_handle }) =>
      typeof message_id === 'string' && typeof to_handle === 'string'
        ? [{ id: message_id, toHandle: to_handle }]
        : []
    )
}

/** Open same-agent requests whose `answersRequest` names this question. */
export function passedOnRequestIds(db: OrchestrationDb, messageId: string): string[] {
  return openPassedOn(db, messageId).map((row) => row.id)
}

/** Other chats of the same agent this question was passed on to (`answersRequest`), still open. */
export function passedOnParties(db: OrchestrationDb, messageId: string): string[] {
  const parties = new Set<string>()
  for (const { toHandle } of openPassedOn(db, messageId)) {
    const party = mailboxChatParty(db, toHandle)
    if (party) {
      parties.add(party)
    }
  }
  return [...parties]
}

function passedOnWorking(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  messageId: string
): boolean {
  return passedOnParties(db, messageId).some((party) => busy(db, facts, party))
}

/** Questions this taker holds whose asker may still be owed a notice, worker asks first. */
export function awaitingQuestions(
  db: OrchestrationDb,
  taker: string
): { messageId: string; kind: QuestionKind }[] {
  return QUESTION_KINDS.flatMap((kind) =>
    db.db
      .prepare(`SELECT message_id FROM ${QUESTION_TABLE[kind]} WHERE awaiting = 1 AND taken_by = ?`)
      .all(taker)
      .flatMap(({ message_id }) =>
        typeof message_id === 'string' ? [{ messageId: message_id, kind }] : []
      )
  )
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

/** Decides each question `taker` holds, and tells the askers owed a notice now. */
export function reconcileQuestions(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  write: QuestionNoticeWriter,
  taker: string
): QuestionNotice[] {
  const candidates = awaitingQuestions(db, taker)
  if (candidates.length === 0 || busy(db, facts, taker)) {
    return []
  }
  const told: QuestionNotice[] = []
  for (const { messageId, kind } of candidates) {
    const table = QUESTION_TABLE[kind]
    const notice = runLifecycleWriteTransaction(db.db, 'agent_question_notice', () => {
      // Decided again inside the write, so a commit that raced the reads above is seen; a worker
      // ask told just before can have woken the worker started for this one.
      if (
        busy(db, facts, taker) ||
        linkedWorking(db, facts, messageId) ||
        (kind === 'bot' && passedOnWorking(db, facts, messageId))
      ) {
        return null
      }
      const still = db.db
        .prepare(`SELECT 1 FROM ${table} WHERE message_id = ? AND awaiting = 1`)
        .get(messageId)
      if (!still) {
        return null
      }
      const decided: QuestionNotice = { messageId, taker, kind }
      if (write(decided) !== 'told') {
        return null
      }
      // Every outcome writer clears it; a question with no record to tell ends here too.
      db.db.prepare(`UPDATE ${table} SET awaiting = NULL WHERE message_id = ?`).run(messageId)
      return decided
    })
    if (notice) {
      told.push(notice)
    }
  }
  return told
}
