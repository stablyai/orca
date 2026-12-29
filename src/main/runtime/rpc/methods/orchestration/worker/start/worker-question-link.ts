// `worker-start --for <question>`: the question a worker is started to answer, linked only when the
// caller took it or reads the mailbox it sits in. A start is never refused for this: an unlinked
// worker still starts, and the receipt says why it isn't linked.
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { hasRunBindingKey } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import {
  callerMailTaker,
  getQuestionTaker,
  mailTakerKey,
  sessionMailTaker,
  stampQuestionTakes
} from '../../../../../orchestration/db/messages/mail-taker'
import { noteQuestionEdge } from '../../../../../orchestration/db/messages/question-edges'
import {
  clearInferredQuestionLink,
  isQuestionLinkInferred
} from '../../../../../orchestration/db/questions/inferred-question-link'
import { botRequestRecord } from '../../messaging/bot-request-record'
import { getRemoteOwnedQuestion } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { botRequestSenderName } from '../../../../../../bots/requests/bot-request-view'
import type { WorkerStartInput } from './worker-start-input'

export type WorkerQuestionLink =
  | {
      question: string
      linked: true
      /** Records the take once the start produced a worker; the link holds only if the caller has it. */
      take?: (started: boolean) => WorkerQuestionLink
    }
  | { question: string; linked: false; why: string }

export function prepareWorkerQuestionLink(
  db: OrchestrationDb,
  params: WorkerStartInput,
  caller: OrchestrationCallerIdentity | null,
  followUpOf?: string
) {
  const open = params.forQuestion === undefined ? findOpenQuestion(db, caller) : undefined
  const questionInferred =
    open?.onlyBotQuestion === true &&
    params.on === undefined &&
    ![params.retryOf, followUpOf].some((earlier) => earlier && keepsNamedQuestion(db, earlier))
  const forQuestion = questionInferred ? open.id : params.forQuestion
  const questionLink =
    forQuestion !== undefined
      ? linkWorkerToQuestion(db, forQuestion, caller, params.on !== undefined)
      : undefined
  const linkedParams = {
    ...params,
    forQuestion: questionLink?.linked ? forQuestion : undefined,
    questionInferred
  }
  return {
    linkedParams,
    withLink: <T>(started: T): T => {
      const reminder =
        open && !questionLink && isQuestionOpen(db, open.id)
          ? formatOpenQuestionReminder(open, followUpReminderDispatchId(followUpOf, started))
          : undefined
      return withOpenQuestion(reminder, withQuestionLink(questionLink, started))
    }
  }
}

/** A retry or follow-up keeps the unanswered question an agent named for its earlier start. */
function keepsNamedQuestion(db: OrchestrationDb, dispatchId: string): boolean {
  const question = db.dispatches.getDispatchContextById(dispatchId)?.for_message_id
  if (!question || isQuestionLinkInferred(db, dispatchId)) {
    return false
  }
  return db.botRequests.getBotRequest(question)
    ? db.botRequestOutcomes.getBotRequestOutcome(question) === null
    : db.db
        .prepare(
          `SELECT 1 FROM question_threads WHERE message_id = ?1 AND status = 'pending'
           UNION ALL SELECT 1 FROM remote_owned_questions WHERE message_id = ?1 AND ended IS NULL`
        )
        .get(question) !== undefined
}

function followUpReminderDispatchId(
  followUpOf: string | undefined,
  started: unknown
): string | undefined {
  if (!followUpOf) {
    return undefined
  }
  const workerStarted =
    started !== null &&
    typeof started === 'object' &&
    (!('state' in started) || started.state !== 'failed')
  const dispatchId =
    workerStarted && 'dispatchId' in started && typeof started.dispatchId === 'string'
      ? started.dispatchId
      : undefined
  return dispatchId || followUpOf
}

// Earlier builds stamped a structured worker's checked mail with its handle, not its session.
function ownTakerKeys(caller: OrchestrationCallerIdentity): string[] {
  const keys = new Set([mailTakerKey(callerMailTaker(caller))])
  if (caller.terminalHandle) {
    keys.add(mailTakerKey({ kind: 'terminal', handle: caller.terminalHandle }))
  }
  if (caller.orcaSessionId) {
    keys.add(mailTakerKey(sessionMailTaker(caller.orcaSessionId)))
  }
  return [...keys]
}

export function unlinkedOnPairedComputer(question: string): WorkerQuestionLink {
  return {
    question,
    linked: false,
    why: "a worker on a paired computer can't be linked to a question"
  }
}

export function linkWorkerToQuestion(
  db: OrchestrationDb,
  question: string,
  caller: OrchestrationCallerIdentity | null,
  paired: boolean
): WorkerQuestionLink {
  const unlinked = (why: string): WorkerQuestionLink => ({ question, linked: false, why })
  if (!caller) {
    return unlinked("Orca can't tell which agent is starting this worker")
  }
  if (paired) {
    return unlinkedOnPairedComputer(question)
  }
  const message = db.inbox.getMessageById(question)
  const asked =
    message?.type === 'question' &&
    (db.botRequests.getBotRequest(question)?.purpose === 'question' ||
      db.questions.getQuestionRaw(question) !== undefined ||
      getRemoteOwnedQuestion(db, question) !== undefined)
  if (!message || !asked) {
    return unlinked(`${question} is not a question this Orca holds`)
  }
  const taker = callerMailTaker(caller)
  const own = ownTakerKeys(caller)
  const takenByCaller = (takenBy: string) => own.includes(takenBy)
  const takenBy = getQuestionTaker(db, question)
  if (takenBy !== null) {
    return takenByCaller(takenBy)
      ? { question, linked: true }
      : unlinked(`${question} was taken by someone else`)
  }
  if (message.read === 1) {
    return unlinked(`${question} was read before Orca recorded who took it`)
  }
  const ownDispatch = caller.terminalHandle
    ? db.dispatchLookup.getActiveDispatchForIdentity(
        caller.terminalHandle,
        caller.paneKey ?? undefined
      )
    : undefined
  const mailboxes = new Set([
    caller.address,
    ...(ownDispatch ? [`dispatch:${ownDispatch.id}`] : []),
    ...(hasRunBindingKey(caller)
      ? db.runs.runsBoundToCoordinator(caller).map((run) => `run:${run.id}`)
      : [])
  ])
  if (!mailboxes.has(message.to_handle)) {
    return unlinked(`${question} was not sent to you`)
  }
  // The start can come before the delivery that hands it over; the take is recorded once it starts.
  return {
    question,
    linked: true,
    take: (started) => {
      if (!started) {
        return unlinked(`no worker started for ${question}`)
      }
      stampQuestionTakes(db, [question], taker)
      const after = getQuestionTaker(db, question)
      return after !== null && takenByCaller(after)
        ? { question, linked: true }
        : unlinked(`${question} was taken by someone else while the worker started`)
    }
  }
}

function isQuestionOpen(db: OrchestrationDb, messageId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM bot_requests b
         LEFT JOIN bot_request_outcomes o ON o.message_id = b.message_id
         WHERE b.message_id = ? AND b.purpose = 'question'
           AND (b.awaiting = 1 OR (b.taken_by IS NULL AND o.message_id IS NULL))
       UNION ALL
       SELECT 1 FROM question_threads
         WHERE message_id = ?
           AND (awaiting = 1 OR (taken_by IS NULL AND status = 'pending' AND told IS NULL))
       UNION ALL
       SELECT 1 FROM remote_owned_questions
         WHERE message_id = ?
           AND (awaiting = 1 OR (taken_by IS NULL AND ended IS NULL))
       LIMIT 1`
    )
    .get(messageId, messageId, messageId)
  return row !== undefined
}

/** Links an active Dispatch to a question (`send --to dispatch:<id> --for <id>`), using the same
 *  rules as `worker-start --for`, never overwriting a link someone made to another open question,
 *  and firing the same dispatch edge so the reconciler re-decides. */
export function linkActiveDispatchToQuestion(
  db: OrchestrationDb,
  dispatchId: string,
  question: string,
  caller: OrchestrationCallerIdentity | null
): WorkerQuestionLink {
  const link = linkWorkerToQuestion(db, question, caller, false)
  if (!link.linked) {
    return link
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
    return { question, linked: false, why: `Dispatch ${dispatchId} is no longer active` }
  }
  const existing = dispatch.for_message_id
  const replaced = existing !== null && existing !== question ? existing : null
  if (
    replaced !== null &&
    isQuestionOpen(db, replaced) &&
    !isQuestionLinkInferred(db, dispatchId)
  ) {
    return {
      question,
      linked: false,
      why: `Dispatch ${dispatchId} is already tied to open question ${replaced}; start a new worker for ${question}`
    }
  }
  const outcome = link.take ? link.take(true) : { question, linked: true as const }
  if (!outcome.linked) {
    return outcome
  }
  clearInferredQuestionLink(db, dispatchId)
  const changes = db.db
    .prepare(
      `UPDATE dispatch_contexts SET for_message_id = ?
       WHERE id = ? AND status IN ('pending', 'dispatched') AND for_message_id IS ?`
    )
    .run(question, dispatchId, existing).changes
  if (changes !== 1) {
    return { question, linked: false, why: `Dispatch ${dispatchId} is no longer active` }
  }
  noteQuestionEdge({ kind: 'dispatch', id: dispatchId, leftQuestion: replaced ?? undefined })
  return outcome
}

/** The start receipt with its `--for` outcome; a start that produced no worker takes nothing. */
export function withQuestionLink<T>(link: WorkerQuestionLink | undefined, started: T): T {
  if (!link || !started || typeof started !== 'object') {
    return started
  }
  const workerStarted = !('state' in started) || started.state !== 'failed'
  const forQuestion: WorkerQuestionLink = !link.linked
    ? link
    : (link.take?.(workerStarted) ?? { question: link.question, linked: true })
  return { ...started, forQuestion } satisfies AddedReplyField<WorkerStartReceipt, 'forQuestion'>
}

/** For a start without `--for`: the newest question the caller took and hasn't answered. A lone
 *  question from a bot is taken as what the worker is for; otherwise the caller is reminded. */
function findOpenQuestion(
  db: OrchestrationDb,
  caller: OrchestrationCallerIdentity | null
): { id: string; asker: string; onlyBotQuestion: boolean } | undefined {
  const own = caller ? ownTakerKeys(caller) : []
  if (own.length === 0) {
    return undefined
  }
  const takers = own.map(() => '?').join(',')
  const newest = db.db
    .prepare(
      `SELECT id, from_handle, COALESCE(
         (SELECT dispatch_id FROM question_threads WHERE message_id = messages.id),
         (SELECT dispatch_id FROM remote_owned_questions WHERE message_id = messages.id)
       ) AS worker FROM messages WHERE id IN (
         SELECT message_id FROM bot_requests WHERE awaiting = 1 AND taken_by IN (${takers})
         UNION SELECT message_id FROM question_threads WHERE awaiting = 1 AND taken_by IN (${takers})
         UNION SELECT message_id FROM remote_owned_questions
         WHERE awaiting = 1 AND taken_by IN (${takers})
       ) ORDER BY sequence DESC LIMIT 2`
    )
    .all(...own, ...own, ...own)
  const { id, from_handle: from, worker } = newest[0] ?? {}
  if (typeof id !== 'string') {
    return undefined
  }
  const record = botRequestRecord(db, id)
  const asker = record
    ? botRequestSenderName(record, typeof from === 'string' ? from : '')
    : typeof worker === 'string'
      ? `your worker on Dispatch ${worker}`
      : 'another agent'
  return {
    id,
    asker,
    onlyBotQuestion: newest.length === 1 && db.botRequests.getBotRequest(id)?.purpose === 'question'
  }
}

function formatOpenQuestionReminder(
  open: { id: string; asker: string },
  followUpDispatchId?: string
): string {
  return followUpDispatchId
    ? `You have an open question from ${open.asker} (${open.id}). If this worker is for it, run \`orchestration send --to dispatch:${followUpDispatchId} --for ${open.id} --subject '<summary>'\`. In cmd.exe use plain words with double quotes, as in \`--subject "Please check"\`.`
    : `You have an open question from ${open.asker} (${open.id}). If this worker is for it, add --for ${open.id}.`
}

/** The start receipt with the caller's open-question reminder, when it has one. */
export function withOpenQuestion<T>(reminder: string | undefined, started: T): T {
  return reminder && started && typeof started === 'object'
    ? ({ ...started, openQuestion: reminder } satisfies AddedReplyField<
        WorkerStartReceipt,
        'openQuestion'
      >)
    : started
}
