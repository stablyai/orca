// Whether an agent question's asker is owed a notice now: its taker stopped without answering, no
// delivery would wake that taker, no worker started `--for` the question still runs, and no request
// it sent on to answer it is still worked on. Each fact that can't be read counts toward telling; at
// worst the asker hears once and the answer still lands later.
import { CLAIM_QUESTION_REMINDER } from '../../db/questions/question-reminders'
import { questionReminderMail, type QuestionReminder } from './question-reminder-mail'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  selectOrchestrationPointerMessageIds,
  selectOrchestrationPointerSequence
} from '../terminal-pointer/mailbox-pointer-eligibility'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { mailTakerKey, sessionMailTaker } from '../../db/messages/mail-taker'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'

/** What a decision reads about a party (a taker key, or a linked worker's), read fresh by the caller. */
export type QuestionPartyFacts = {
  /** Its lead turn runs, owes a queued send or left background work that may bring the answer, with
   *  no person asked. Unreadable → false. */
  running(party: string): boolean
  /** Its turn waits on a person while it still reads this mailbox, so it may still
   *  answer what was asked there. Unreadable → false. */
  awaitsPerson(party: string, mailbox: string): boolean
  /** The mailboxes a delivery pass would hand this party mail from now; none when it can't attach. */
  mailboxes(party: string): readonly string[]
  /** Its last turn is recorded as a success and it still takes this mailbox's mail, so it may
   *  answer later (say, once its user has). Unknown → false. */
  stillReads(party: string, mailbox: string): boolean
  /** A delivery pass is handing this mailbox's mail to the party right now (in memory, ended in a
   *  `finally`), so no durable row can hold a question after its handover settled or failed. */
  handingOver(party: string, mailbox: string): boolean
  /** The taker key of a Dispatch's worker; null while it has none yet. */
  dispatchParty(dispatchId: string): string | null
  /** Its bot is gone from this Orca, so no answer it waits on can be passed on. */
  botDeleted(botId: string): boolean
}

export type QuestionKind = 'worker-ask' | 'remote-ask' | 'bot'
export type QuestionNotice = {
  messageId: string
  taker: string
  kind: QuestionKind
  /** Its taker's turn succeeded and it may still answer. */
  takerStillReads: boolean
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
 *  'sending': the notice goes to a paired computer, which records the outcome once it lands.
 *  'held': its taker waits on a person and may still answer, so it stays awaiting for its end. */
export type QuestionNoticeWriter = (
  notice: QuestionNotice
) => 'told' | 'unverified' | 'sending' | 'held'

// Takers that never run again: a caller with no agent behind it, or a drop.
const NEVER_RUNS = /^(shell|reply|orca|dropped:.*)$/

const RESERVED_WAKE_TYPES = new Set(['heartbeat'])

/** True when any mailbox holds deliverable follow-up mail (and none holds a queued incoming bot
 *  request that would start a new request turn instead of re-settling the prior acting turn). */
export function hasDeliverableFollowUpMail(
  db: OrchestrationDb,
  mailboxes: readonly string[],
  ignoreIds?: readonly string[]
): boolean {
  let hasFollowUp = false
  for (const mailboxHandle of mailboxes) {
    const ids = selectOrchestrationPointerMessageIds({
      db,
      mailboxHandle,
      waiters: undefined,
      reservedTypes: RESERVED_WAKE_TYPES,
      excludeIds: ignoreIds
    })
    if (ids.length === 0) {
      continue
    }
    if (ids.some((id) => db.botRequests.getBotRequest(id) !== undefined)) {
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
    (mailboxHandle) =>
      selectOrchestrationPointerMessageIds({
        db,
        mailboxHandle,
        waiters: undefined,
        reservedTypes: RESERVED_WAKE_TYPES,
        excludeIds: ignoreIds
      }).length > 0
  )
}

function wakePending(db: OrchestrationDb, facts: QuestionPartyFacts, party: string): boolean {
  return facts.mailboxes(party).some(
    (mailboxHandle) =>
      facts.handingOver(party, mailboxHandle) ||
      selectOrchestrationPointerSequence({
        db,
        mailboxHandle,
        waiters: undefined,
        reservedTypes: RESERVED_WAKE_TYPES
      }) !== undefined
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
    const state = db.workerDispatches.getWorkerDispatch(dispatchId)?.state
    // A worker still starting has no turn to observe yet; its start settles through E5. One whose
    // start ended unknown with nothing attached may never report, so it holds nothing.
    return state === 'starting' || (party ? busy(db, facts, party) : state !== 'start_unknown')
  })
}

function mailboxChatParty(db: OrchestrationDb, toHandle: string): string | null {
  if (toHandle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const sessionId = toHandle.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    return sessionId ? mailTakerKey(sessionMailTaker(sessionId)) : null
  }
  if (toHandle.startsWith('run:')) {
    const run = db.runs.getRun(toHandle.slice('run:'.length))
    const sessionId = run ? currentRunCoordinatorOrcaSessionId(run) : null
    return sessionId ? mailTakerKey(sessionMailTaker(sessionId)) : null
  }
  return null
}

type PassedOnRequest = { id: string; toHandle: string; sameBot: boolean; undecided: boolean }

/** The taker's open requests, to any local bot, whose `answersRequest` names this question. */
function openPassedOn(db: OrchestrationDb, messageId: string): PassedOnRequest[] {
  return db.db
    .prepare(
      `SELECT f.message_id, m.to_handle, f.to_bot_id = q.to_bot_id AS same_bot,
         f.awaiting = 1 AND NOT EXISTS (
           SELECT 1 FROM bot_request_pending_notices p WHERE p.message_id = f.message_id
         ) AS undecided
       FROM bot_requests q
       CROSS JOIN open_bot_requests ob
       CROSS JOIN bot_requests f ON f.message_id = ob.message_id
       CROSS JOIN messages m ON m.id = f.message_id
       WHERE q.message_id = ?
         AND f.from_bot_id = q.to_bot_id
         AND json_valid(f.record)
         AND json_extract(f.record, '$.answersRequest') = q.message_id`
    )
    .all(messageId)
    .flatMap(({ message_id, to_handle, undecided, same_bot }) =>
      typeof message_id === 'string' && typeof to_handle === 'string'
        ? [
            {
              id: message_id,
              toHandle: to_handle,
              sameBot: same_bot === 1,
              undecided: undecided === 1
            }
          ]
        : []
    )
}

/** Open same-agent requests whose `answersRequest` names this question. */
export function passedOnRequestIds(db: OrchestrationDb, messageId: string): string[] {
  return openPassedOn(db, messageId).flatMap((row) => (row.sameBot ? [row.id] : []))
}

/** The chats, of any local bot, this question was passed on to (`answersRequest`), still open. */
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
  const takerBotId = db.botRequests.getBotRequest(messageId)?.to_bot_id
  if (takerBotId && facts.botDeleted(takerBotId)) {
    return false
  }
  return openPassedOn(db, messageId).some(({ undecided, toHandle }) => {
    // Its own decision ends it or tells this taker it waits on its owner; either decides again.
    if (undecided) {
      return true
    }
    const party = mailboxChatParty(db, toHandle)
    return party !== null && busy(db, facts, party)
  })
}

/** Questions this taker holds whose asker may still be owed a notice, worker asks first. */
export function awaitingQuestions(
  db: OrchestrationDb,
  taker: string
): { messageId: string; kind: QuestionKind; reminder?: QuestionReminder }[] {
  return QUESTION_KINDS.flatMap((kind) => {
    const table = QUESTION_TABLE[kind]
    const sql =
      db.questionReminderIntervalMs && kind !== 'bot'
        ? `SELECT q.message_id, s.due_at, s.run_id, s.generation, s.sent
         FROM ${table} q LEFT JOIN question_reminders s ON s.message_id = q.message_id AND s.taker = q.taken_by
         WHERE q.awaiting = 1 AND q.taken_by = ?`
        : `SELECT message_id FROM ${table} WHERE awaiting = 1 AND taken_by = ?`
    return db.db
      .prepare(sql)
      .all(taker)
      .flatMap(({ message_id, due_at, run_id, generation, sent }) => {
        if (typeof message_id !== 'string') {
          return []
        }
        const reminder =
          typeof due_at === 'number' &&
          typeof run_id === 'string' &&
          typeof generation === 'number' &&
          typeof sent === 'number'
            ? { dueAt: due_at, runId: run_id, generation, number: sent + 1 }
            : undefined
        return [{ messageId: message_id, kind, reminder }]
      })
  })
}

/** All awaiting takers at startup, or just those asking a paired computer that became reachable. */
export function awaitingTakers(db: OrchestrationDb, environmentId?: string): string[] {
  const sql =
    environmentId === undefined
      ? `SELECT taken_by FROM question_threads WHERE awaiting = 1
       UNION SELECT taken_by FROM remote_owned_questions WHERE awaiting = 1
       UNION SELECT taken_by FROM bot_requests WHERE awaiting = 1`
      : `SELECT DISTINCT taken_by FROM remote_owned_questions
       WHERE awaiting = 1 AND environment_id = ?`
  return db.db
    .prepare(sql)
    .all(...(environmentId === undefined ? [] : [environmentId]))
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** The takers whose questions this Dispatch, or a Dispatch above it, was started for, the takers
 *  of awaiting child questions addressed to this Dispatch, and the taker of the question it left. */
export function takersLinkedTo(
  db: OrchestrationDb,
  dispatchId: string,
  leftQuestion: string | null = null
): string[] {
  return db.db
    .prepare(
      `WITH RECURSIVE up(id, creator, for_id) AS (
         SELECT id, creator_dispatch_id, for_message_id FROM dispatch_contexts WHERE id = ?1
         UNION SELECT NULL, NULL, ?2
         UNION SELECT d.id, d.creator_dispatch_id, d.for_message_id
         FROM dispatch_contexts d JOIN up ON d.id = up.creator
       )
       SELECT b.taken_by FROM up JOIN bot_requests b ON b.message_id = up.for_id
       WHERE b.awaiting = 1
       UNION SELECT q.taken_by FROM up JOIN question_threads q ON q.message_id = up.for_id
       WHERE q.awaiting = 1
       UNION SELECT r.taken_by FROM up JOIN remote_owned_questions r ON r.message_id = up.for_id
       WHERE r.awaiting = 1
       UNION SELECT q.taken_by FROM messages m JOIN question_threads q ON q.message_id = m.id
       WHERE m.to_handle = 'dispatch:' || ?1 AND m.type = 'question' AND q.awaiting = 1`
    )
    .all(dispatchId, leftQuestion)
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** The taker of the still-awaiting question this request was sent on to answer. */
export function parentQuestionTakers(db: OrchestrationDb, messageId: string): string[] {
  return db.db
    .prepare(
      `SELECT q.taken_by FROM bot_requests f
       CROSS JOIN bot_requests q ON q.message_id =
         CASE WHEN json_valid(f.record) THEN json_extract(f.record, '$.answersRequest') END
       WHERE f.message_id = ? AND q.awaiting = 1`
    )
    .all(messageId)
    .flatMap(({ taken_by }) => (typeof taken_by === 'string' ? [taken_by] : []))
}

/** Decides each question `taker` holds, and tells the askers owed a notice now. */
export function reconcileQuestions(
  db: OrchestrationDb,
  facts: QuestionPartyFacts,
  write: QuestionNoticeWriter,
  taker: string,
  notifyReminder?: (mailbox: string) => void
): QuestionNotice[] {
  const candidates = awaitingQuestions(db, taker)
  const reminding = notifyReminder && facts.running(taker)
  if (candidates.length === 0 || (!reminding && busy(db, facts, taker))) {
    return []
  }
  const told: QuestionNotice[] = []
  for (const { messageId, kind, reminder } of candidates) {
    if (reminding && (!reminder || reminder.dueAt > Date.now())) {
      continue
    }
    const table = QUESTION_TABLE[kind]
    const notice = runLifecycleWriteTransaction(db.db, 'agent_question_notice', () => {
      // Only a worker stays waiting on a person; a bot's asker is told its question is held.
      const mailbox = kind === 'bot' ? '' : (db.inbox.getMessageById(messageId)?.to_handle ?? '')
      // Decided again inside the write, so a commit that raced the reads above is seen; a worker
      // ask told just before can have woken the worker started for this one.
      if (
        (!reminding && busy(db, facts, taker)) ||
        linkedWorking(db, facts, messageId) ||
        facts.awaitsPerson(taker, mailbox) ||
        (kind === 'bot' && passedOnWorking(db, facts, messageId))
      ) {
        return null
      }
      if (reminding && reminder) {
        if (!facts.mailboxes(taker).includes(mailbox) || facts.handingOver(taker, mailbox)) {
          return null
        }
        const mail = questionReminderMail(messageId, reminder)
        const claim = db.db
          .prepare(CLAIM_QUESTION_REMINDER)
          .run(mail.id, messageId, taker, reminder.generation, reminder.number, Date.now())
        if (!claim.changes) {
          return null
        }
        db.messages.insertMessage(mail)
        return mailbox
      }
      const still = db.db
        .prepare(`SELECT 1 FROM ${table} WHERE message_id = ? AND awaiting = 1`)
        .get(messageId)
      if (!still) {
        return null
      }
      const takerStillReads = facts.stillReads(taker, mailbox)
      const decided: QuestionNotice = { messageId, taker, kind, takerStillReads }
      if (write(decided) !== 'told') {
        return null
      }
      // Every outcome writer clears it; a question with no record to tell ends here too.
      db.db.prepare(`UPDATE ${table} SET awaiting = NULL WHERE message_id = ?`).run(messageId)
      return decided
    })
    if (typeof notice === 'string') {
      notifyReminder?.(notice)
    } else if (notice) {
      told.push(notice)
    }
  }
  return told
}
