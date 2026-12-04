// `worker-start --for <question>`: the question a worker is started to answer, linked only when the
// caller took it or reads the mailbox it sits in. A start is never refused for this: an unlinked
// worker still starts, and the receipt says why it isn't linked.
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
import { botRequestRecord } from '../../messaging/bot-request-record'
import { getRemoteOwnedQuestion } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { botRequestSenderName } from '../../../../../../bots/bot-request-view'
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
  const questionLink =
    params.forQuestion !== undefined
      ? linkWorkerToQuestion(db, params.forQuestion, caller, params.on !== undefined)
      : undefined
  const linkedParams =
    questionLink && !questionLink.linked ? { ...params, forQuestion: undefined } : params
  const open =
    params.forQuestion === undefined ? findOpenQuestionForReminder(db, caller) : undefined
  return {
    linkedParams,
    withLink: <T>(started: T): T => {
      const reminder = open
        ? formatOpenQuestionReminder(open, followUpReminderDispatchId(followUpOf, started))
        : undefined
      return withOpenQuestion(reminder, withQuestionLink(questionLink, started))
    }
  }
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
  const message = db.getMessageById(question)
  const asked =
    message?.type === 'question' &&
    (db.getBotRequest(question)?.purpose === 'question' ||
      db.getQuestionRaw(question) !== undefined ||
      getRemoteOwnedQuestion(db, question) !== undefined)
  if (!message || !asked) {
    return unlinked(`${question} is not a question this Orca holds`)
  }
  if (isQuestionClosed(db, question)) {
    return unlinked(`${question} is already closed`)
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
    ? db.getActiveDispatchForIdentity(caller.terminalHandle, caller.paneKey ?? undefined)
    : undefined
  const mailboxes = new Set([
    caller.address,
    ...(ownDispatch ? [`dispatch:${ownDispatch.id}`] : []),
    ...(hasRunBindingKey(caller)
      ? db.runsBoundToCoordinator(caller).map((run) => `run:${run.id}`)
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
      if (isQuestionClosed(db, question)) {
        return unlinked(`${question} is already closed`)
      }
      stampQuestionTakes(db, [question], taker)
      const after = getQuestionTaker(db, question)
      return after !== null && takenByCaller(after)
        ? { question, linked: true }
        : unlinked(`${question} was taken by someone else while the worker started`)
    }
  }
}

function isQuestionClosed(db: OrchestrationDb, question: string): boolean {
  const botRequest = db.getBotRequest(question)
  if (botRequest?.purpose === 'question') {
    if (db.getBotRequestOutcome(question) !== null) {
      return true
    }
    const row = db.db
      .prepare('SELECT taken_by, awaiting FROM bot_requests WHERE message_id = ?')
      .get(question)
    return typeof row?.taken_by === 'string' && row.awaiting !== 1
  }
  const workerAsk = db.getQuestionRaw(question)
  if (workerAsk !== undefined) {
    if (workerAsk.status !== 'pending' || workerAsk.told !== null) {
      return true
    }
    const row = db.db
      .prepare('SELECT taken_by, awaiting FROM question_threads WHERE message_id = ?')
      .get(question)
    return typeof row?.taken_by === 'string' && row.awaiting !== 1
  }
  const remoteAsk = getRemoteOwnedQuestion(db, question)
  if (remoteAsk !== undefined) {
    return remoteAsk.ended !== null || (remoteAsk.taken_by !== null && remoteAsk.awaiting !== 1)
  }
  return false
}

/** Links an active Dispatch to a question (`send --to dispatch:<id> --for <id>`), using the same
 *  rules as `worker-start --for`, and fires the same dispatch edge so the reconciler re-decides. */
export function linkActiveDispatchToQuestion(
  db: OrchestrationDb,
  dispatchId: string,
  question: string,
  caller: OrchestrationCallerIdentity | null,
  paired: boolean
): WorkerQuestionLink {
  const link = linkWorkerToQuestion(db, question, caller, paired)
  if (!link.linked) {
    return link
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
    return { question, linked: false, why: `Dispatch ${dispatchId} is no longer active` }
  }
  const outcome = link.take ? link.take(true) : { question, linked: true as const }
  if (!outcome.linked) {
    return outcome
  }
  const priorForMessageId = dispatch.for_message_id
  const changes = db.db
    .prepare(
      `UPDATE dispatch_contexts SET for_message_id = ?
       WHERE id = ? AND status IN ('pending', 'dispatched')`
    )
    .run(question, dispatchId).changes
  if (changes !== 1) {
    return { question, linked: false, why: `Dispatch ${dispatchId} is no longer active` }
  }
  noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
  if (priorForMessageId && priorForMessageId !== question) {
    const priorTaker = getQuestionTaker(db, priorForMessageId)
    if (priorTaker) {
      noteQuestionEdge({ kind: 'take', taker: priorTaker })
    }
  }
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
  return { ...started, forQuestion }
}

/** For a start without `--for`: the newest question the caller took and hasn't answered, so it can
 *  link the worker to it. A caller with no open question gets nothing. */
export function openQuestionReminder(
  db: OrchestrationDb,
  caller: OrchestrationCallerIdentity | null,
  followUpDispatchId?: string
): string | undefined {
  const open = findOpenQuestionForReminder(db, caller)
  return open ? formatOpenQuestionReminder(open, followUpDispatchId) : undefined
}

function findOpenQuestionForReminder(
  db: OrchestrationDb,
  caller: OrchestrationCallerIdentity | null
): { id: string; asker: string } | undefined {
  const own = caller ? ownTakerKeys(caller) : []
  if (own.length === 0) {
    return undefined
  }
  const takers = own.map(() => '?').join(',')
  const id = db.db
    .prepare(
      `SELECT id FROM messages WHERE id IN (
         SELECT message_id FROM bot_requests WHERE awaiting = 1 AND taken_by IN (${takers})
         UNION SELECT message_id FROM question_threads WHERE awaiting = 1 AND taken_by IN (${takers})
         UNION SELECT message_id FROM remote_owned_questions
         WHERE awaiting = 1 AND taken_by IN (${takers})
       ) ORDER BY sequence DESC LIMIT 1`
    )
    .get(...own, ...own, ...own)?.id
  if (typeof id !== 'string') {
    return undefined
  }
  const record = botRequestRecord(db, id)
  const worker = record
    ? undefined
    : (db.getQuestionRaw(id)?.dispatch_id ?? getRemoteOwnedQuestion(db, id)?.dispatch_id)
  // Only the sender column: the row's body and payload can be large.
  const from = record
    ? db.db.prepare('SELECT from_handle FROM messages WHERE id = ?').get(id)?.from_handle
    : undefined
  const asker = record
    ? botRequestSenderName(record, typeof from === 'string' ? from : '')
    : worker
      ? `your worker on Dispatch ${worker}`
      : 'another agent'
  return { id, asker }
}

function formatOpenQuestionReminder(
  open: { id: string; asker: string },
  followUpDispatchId?: string
): string {
  return followUpDispatchId
    ? `You have an open question from ${open.asker} (${open.id}). If this worker is for it, run \`orchestration send --to dispatch:${followUpDispatchId} --for ${open.id}\`.`
    : `You have an open question from ${open.asker} (${open.id}). If this worker is for it, add --for ${open.id}.`
}

/** The start receipt with the caller's open-question reminder, when it has one. */
export function withOpenQuestion<T>(reminder: string | undefined, started: T): T {
  return reminder && started && typeof started === 'object'
    ? { ...started, openQuestion: reminder }
    : started
}
