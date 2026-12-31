import { ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationStore } from '../orchestration-store'
import type { MessageRow, QuestionRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { exposeQuestionTimestamps } from '../utc-timestamp'
import { reportedCleanly } from '../dispatch-context/answered-worker-continuation'
import { generateId } from '../generated-id'
import { handHelperMailToRun } from '../messages/helper-mailbox-hand-back'
import { noteQuestionEdge } from '../messages/question-edges'
import { resetRunMailboxAudienceCache } from '../messages/run-mailbox-audience-cache'
import { everyColumnOf } from '../row-column-lists'
import { fromQuestionHolderSql } from '../runs/run-coordinator-orca-session'

/** Names the asking Dispatch in the id, so settlement finds its notices in whichever mailbox took them. */
export const peerQuestionNoticeIdPrefix = (dispatchId: string): string =>
  `msg_question_notice_${dispatchId}`

const QUESTION_THREAD_COLUMNS = everyColumnOf<QuestionRow>()([
  'message_id',
  'run_id',
  'dispatch_id',
  'asker_handle',
  'status',
  'answer_message_id',
  'answer_body',
  'answered_by_generation',
  'created_at',
  'answered_at',
  'closed_at',
  'told'
])

/** Still-open asks of Run ?1 (mailbox ?2) that takers ?3 hold; one in a chat card moves with that card. */
const heldRunQuestions = (table: string, open: string) =>
  `SELECT q.message_id FROM ${table} q JOIN messages m ON m.id = q.message_id
   WHERE q.run_id = ?1 AND m.to_handle = ?2 AND m.delivery_contract = 'current_delivery'
     AND q.taken_by IN (SELECT value FROM json_each(?3)) AND ${open}
     AND m.id NOT IN (SELECT message_id FROM structured_mail_sends WHERE mailbox_handle = ?2)`
const HELD_LOCAL_QUESTIONS = heldRunQuestions(
  'question_threads',
  "q.status = 'pending' AND q.told IS NULL"
)
const HELD_REMOTE_QUESTIONS = heldRunQuestions(
  'remote_owned_questions',
  `q.ended IS NULL AND NOT EXISTS (
     SELECT 1 FROM remote_dispatches rd WHERE rd.dispatch_id = q.dispatch_id AND (
       COALESCE(rd.worker_state, '') IN ('succeeded', 'failed', 'stopped', 'abandoned')
       OR (rd.worker_state IS NULL AND rd.status NOT IN ('pending', 'dispatched'))))`
)
// The mail first: the question rows name what is reopened until their taker is cleared.
const REOPEN_RUN_QUESTIONS = [
  `UPDATE messages
   SET read = 0, delivered_at = NULL, pointer_enter_pending = 0, pointer_pty_id = NULL,
       pointer_process_incarnation = NULL, whole_offer_operation_id = NULL
   WHERE id IN (${HELD_LOCAL_QUESTIONS} UNION ALL ${HELD_REMOTE_QUESTIONS})`,
  `UPDATE question_threads SET taken_by = NULL, awaiting = NULL
   WHERE message_id IN (${HELD_LOCAL_QUESTIONS})`,
  `UPDATE remote_owned_questions SET taken_by = NULL, awaiting = NULL
   WHERE message_id IN (${HELD_REMOTE_QUESTIONS})`
]

export class QuestionStore extends OrchestrationStore {
  /** Joins the caller's transaction when one is open. */
  private inOneWrite<T>(write: () => T): T {
    if (this.db.isTransaction) {
      return write()
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private runSql(sql: string, ...params: (string | number | null)[]): void {
    this.db.prepare(sql).run(...params)
  }

  /** Makes the Runs' open asks these takers hold unread again, for whoever reads the Runs now. */
  reopenRunQuestions(runIds: readonly string[], takers: readonly string[]): void {
    this.inOneWrite(() => {
      for (const runId of runIds) {
        const mailbox = `run:${runId}`
        for (const sql of REOPEN_RUN_QUESTIONS) {
          this.runSql(sql, runId, mailbox, JSON.stringify(takers))
        }
        resetRunMailboxAudienceCache(this.orchestration, mailbox)
      }
    })
  }

  createQuestion(params: {
    runId: string
    dispatchId: string
    askerHandle: string
    question: string
    options?: string[]
    /** The asker's report mailbox; the Run when omitted. */
    to?: string
    senderUnverified?: boolean
    /** `to` is a chat outside the Run. Its mail names no Run: a former coordinator's
     *  would be routed back to the Run it left. */
    outsideRun?: boolean
  }): { question: QuestionRow; message: MessageRow } {
    return this.notifyCrewAfter('createQuestion', params, () =>
      this.inOneWrite(() => {
        this.orchestration.runs.requireRun(params.runId)
        // A finished Dispatch still asks: its worker keeps talking to the coordinator after reporting.
        const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
        if (!dispatch || dispatch.run_id !== params.runId) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${params.dispatchId} is not in Run ${params.runId}.`
          )
        }
        this.orchestration.workerDockSources.changedDispatchProgress(params.dispatchId)
        // A question is its own thread, set at insert so mail queued for a paired coordinator carries it.
        const id = generateId('msg')
        const message = this.orchestration.messages.insertMessage({
          id,
          threadId: id,
          from: `dispatch:${params.dispatchId}`,
          to: params.to ?? `run:${params.runId}`,
          subject: 'Question',
          body: params.question,
          type: 'question',
          payload: JSON.stringify({
            taskId: dispatch.task_id,
            dispatchId: dispatch.id,
            question: params.question,
            options: params.options ?? []
          }),
          senderDispatchId: dispatch.id,
          senderUnverified: params.senderUnverified,
          runId: params.outsideRun ? undefined : params.runId
        })
        this.db
          .prepare(
            `INSERT INTO question_threads (
           message_id, run_id, dispatch_id, asker_handle
         ) VALUES (?, ?, ?, ?)`
          )
          .run(message.id, params.runId, params.dispatchId, params.askerHandle)
        const question = this.getQuestionRaw(message.id) as QuestionRow
        const storedMessage = this.orchestration.inbox.getMessageById(message.id)!
        return { question: exposeQuestionTimestamps(question), message: storedMessage }
      })
    )
  }

  markQuestionTold(messageId: string, told: 'unanswered' | 'dropped'): void {
    this.runSql('UPDATE question_threads SET told = ? WHERE message_id = ?', told, messageId)
  }

  getQuestion(messageId: string): QuestionRow | undefined {
    const question = this.getQuestionRaw(messageId)
    return question ? exposeQuestionTimestamps(question) : undefined
  }

  getQuestionRaw(messageId: string): QuestionRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: QUESTION_THREAD_COLUMNS names every column of QuestionRow.
    return this.db
      .prepare(`SELECT ${QUESTION_THREAD_COLUMNS} FROM question_threads WHERE message_id = ?`)
      .get(messageId) as QuestionRow | undefined
  }

  answerQuestion(
    params: {
      messageId: string
      runId: string
      body: string
      captureSender?: () => string | undefined
      senderUnverified?: boolean
      /** Runs in the same write as an answer it takes, never for a repeated one. */
      onAccepted?: (question: QuestionRow, mailbox: string) => void
    } & (
      | { consumerGeneration: number }
      /** A worker answering its own helper, fenced on its Dispatch instead of the Run's consumer. */
      | { answeredBy: { dispatchId: string; consumerGeneration: number } }
      /** The chat outside the Run that it was addressed to, and where the asker reads mail when not its Dispatch. */
      | { addressee: string; asker?: { to: string; runId: string | undefined } }
    )
  ): {
    question: QuestionRow
    message: MessageRow
    duplicate: boolean
    /** Answered after its worker finished, so an answer no ask takes is that worker's follow-up mail. */
    continuesWorker: boolean
  } {
    return this.notifyCrewAfter('answerQuestion', params, () =>
      this.inOneWrite(() => {
        const answeredBy = 'answeredBy' in params ? params.answeredBy : null
        const byDispatch = answeredBy?.dispatchId ?? null
        const addressee = 'addressee' in params ? params.addressee : null
        const generation = 'consumerGeneration' in params ? params.consumerGeneration : null
        if (generation !== null) {
          this.orchestration.runDeliveries.requireCurrentConsumer(params.runId, generation)
        }
        const question = this.getQuestionRaw(params.messageId)
        if (
          !question ||
          question.run_id !== params.runId ||
          (addressee !== null &&
            this.orchestration.inbox.getMessageById(question.message_id)?.to_handle !== addressee)
        ) {
          throw new OrchestrationError(
            'question_not_found',
            `Question ${params.messageId} was not found in Run ${params.runId}.`
          )
        }
        if (answeredBy !== null) {
          const answerer = this.orchestration.dispatches.getDispatchContextById(
            answeredBy.dispatchId
          )
          if (
            this.orchestration.inbox.getMessageById(question.message_id)?.to_handle !==
              `dispatch:${answeredBy.dispatchId}` ||
            (answerer?.status !== 'pending' && answerer?.status !== 'dispatched') ||
            answerer.consumer_generation !== answeredBy.consumerGeneration
          ) {
            throw new OrchestrationError(
              'consumer_fenced',
              `Question ${params.messageId} was not asked of active Dispatch ${answeredBy.dispatchId}.`
            )
          }
        }
        // Still pending on a finished Dispatch: its worker asked after reporting.
        const continuesWorker =
          question.status === 'pending'
            ? addressee === null && !this.dispatchIsActive(question.dispatch_id)
            : generation !== null && reportedCleanly(this.orchestration, question.dispatch_id)
        if (question.status === 'closed' && !continuesWorker) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Question ${params.messageId} is closed because its Dispatch is inactive.`
          )
        }
        this.orchestration.inbox.markAsRead([question.message_id], { kind: 'reply' })
        const paired = this.orchestration.federatedDispatches.getFederatedDispatch(
          question.dispatch_id
        )
        if (question.status === 'answered') {
          const { inbox } = this.orchestration
          const answer = inbox.getMessageById(question.answer_message_id ?? '')
          if (!answer) {
            throw new Error(`Recorded answer message ${question.answer_message_id} was not found.`)
          }
          const message =
            inbox
              .getThreadMessagesFor(question.message_id, null, answer.sequence)
              .findLast((later) => later.reply_to === question.message_id) ?? answer
          // No row: an older home's relay refused the answer, or it was swept. Resending it is safe in both cases.
          if (
            paired &&
            message.id === answer.id &&
            !this.orchestration.relayQueue.hasQuestionReply(question)
          ) {
            this.orchestration.relayQueue.enqueueQuestionReply(question, answer)
          }
          if (message.body === params.body) {
            return {
              question: exposeQuestionTimestamps(question),
              message,
              duplicate: true,
              continuesWorker: false
            }
          }
          if (generation === null || !this.takesLaterAnswer(question, paired?.protocol_version)) {
            throw new OrchestrationError(
              'answer_conflict',
              `Question ${params.messageId} already has a different answer.`
            )
          }
        }

        this.orchestration.workerDockSources.changedDispatchProgress(question.dispatch_id)
        const asker = 'asker' in params ? params.asker : undefined
        const message = this.orchestration.messages.insertMessage({
          from:
            addressee ?? (byDispatch !== null ? `dispatch:${byDispatch}` : `run:${params.runId}`),
          to: asker?.to ?? `dispatch:${question.dispatch_id}`,
          subject: 'Re: Question',
          answerSenderSnapshot: params.captureSender?.(),
          senderUnverified: params.senderUnverified,
          body: params.body,
          threadId: question.message_id,
          replyTo: question.message_id,
          runId: asker ? asker.runId : params.runId
        })
        // A later answer is only mail: the question keeps its first.
        const updated = this.db
          .prepare(
            `UPDATE question_threads
         SET status = 'answered', answer_message_id = ?, answer_body = ?,
             answered_by_generation = ?, answered_at = datetime('now'), awaiting = NULL
         WHERE message_id = ? AND status IN ('pending', 'closed')`
          )
          .run(message.id, params.body, generation, question.message_id)
        if (Number(updated.changes) > 0) {
          noteQuestionEdge({ kind: 'dispatch', id: question.dispatch_id })
        }
        if (continuesWorker) {
          // As the report's own settlement does, so a restart still continues the worker with it.
          this.orchestration.workerReports.markUnreadMailForFollowUp(question.dispatch_id)
        }
        const answered = this.getQuestionRaw(question.message_id) as QuestionRow
        if (paired) {
          // The worker reads its copy on the execution host. Commit the relay with the mail.
          this.orchestration.relayQueue.enqueueQuestionReply(answered, message)
          this.orchestration.inbox.markAsReadAndDelivered([message.id], { kind: 'orca' })
        }
        params.onAccepted?.(answered, message.to_handle)
        const storedMessage = this.orchestration.inbox.getMessageById(message.id)!
        return {
          question: exposeQuestionTimestamps(answered),
          message: storedMessage,
          duplicate: false,
          continuesWorker
        }
      })
    )
  }

  private dispatchIsActive(dispatchId: string): boolean {
    const status = this.orchestration.dispatches.getDispatchContextById(dispatchId)?.status
    return status === 'pending' || status === 'dispatched'
  }

  /** Only a Run answer can be followed by another reply to the same question. */
  private takesLaterAnswer(
    { dispatch_id: id, answered_by_generation }: QuestionRow,
    protocolVersion: number | undefined
  ): boolean {
    if (answered_by_generation === null) {
      return false
    }
    const { workerDispatches, workerStops } = this.orchestration
    if (!this.dispatchIsActive(id)) {
      return reportedCleanly(this.orchestration, id)
    }
    if (workerStops.isWorkerStopRequested(id)) {
      return false
    }
    return (
      protocolVersion === undefined ||
      (protocolVersion >= ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION &&
        workerDispatches.getWorkerDispatch(id)?.state === 'ready')
    )
  }

  /** Whether the Dispatch's last turn ended on its own pending question: no mail has reached it since it
   *  asked, besides mail holding that question open. */
  awaitsAnswerToLatestQuestion(dispatchId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT EXISTS (
         SELECT 1 FROM question_threads q JOIN messages asked ON asked.id = q.message_id
          WHERE q.dispatch_id = ? AND q.status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM messages m
               WHERE m.to_handle = 'dispatch:' || q.dispatch_id AND m.sequence > asked.sequence
                 -- A hold is a send; a reply to the worker's follow-up can be the answer.
                 AND NOT (m.thread_id IS q.message_id AND m.type <> 'question'
                   AND m.reply_to IS NULL AND ${fromQuestionHolderSql('m.from_handle')})
            )
       ) OR EXISTS (
         -- Bot questions settle through bot request outcomes, outside question_threads. CROSS JOIN keeps
         -- the small open set as the outer loop so the Dispatch's sent history is never scanned.
         SELECT 1 FROM open_bot_requests o
           CROSS JOIN message_dispatch_provenance p ON p.message_id = o.message_id
           CROSS JOIN messages asked ON asked.id = p.message_id
          WHERE p.dispatch_id = ? AND asked.type = 'question'
            AND NOT EXISTS (
              SELECT 1 FROM messages m
               WHERE m.to_handle = 'dispatch:' || p.dispatch_id AND m.sequence > asked.sequence
            )
       ) OR EXISTS (
         -- A paired worker's question lives at its Run home, so only its timestamp orders it here. Its
         -- coordinator is known only there too: here a hold is threaded mail not from the Run itself.
         SELECT 1 FROM remote_questions q
          WHERE q.dispatch_id = ? AND q.status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM messages m
               WHERE m.to_handle = 'dispatch:' || q.dispatch_id AND m.created_at > q.created_at
                 AND (m.thread_id IS NOT q.message_id OR m.type = 'question'
                   OR m.from_handle = 'run:' || m.run_id)
            )
       ) AS pending`
      )
      .get(dispatchId, dispatchId, dispatchId)
    return row?.pending === 1
  }

  listPendingQuestionIdsForDispatch(dispatchId: string): string[] {
    return this.db
      .prepare(
        "SELECT message_id FROM question_threads WHERE dispatch_id = ? AND status = 'pending' ORDER BY rowid"
      )
      .all(dispatchId)
      .flatMap((row) => (typeof row.message_id === 'string' ? [row.message_id] : []))
  }

  closeQuestionsForDispatch(dispatchId: string, continuesWorker = false): string[] {
    return this.notifyCrewAfter('closeQuestionsForDispatch', dispatchId, () => {
      // Unread automatic notices belong to the ended task; ordinary coordinator mail can start a follow-up.
      const { inbox } = this.orchestration
      const notices = inbox.getUnreadMessagesByIdPrefix(peerQuestionNoticeIdPrefix(dispatchId))
      if (notices.length > 0) {
        inbox.markAsReadAndDelivered(
          notices.map(({ id }) => id),
          { kind: 'orca' }
        )
      }
      // Every settlement passes here, so transfer helper mail to the Run here too.
      handHelperMailToRun(this.orchestration, dispatchId, continuesWorker)
      const questionIds = this.listPendingQuestionIdsForDispatch(dispatchId)
      if (questionIds.length === 0) {
        return []
      }
      this.db
        .prepare(
          "UPDATE question_threads SET status = 'closed', closed_at = datetime('now'), awaiting = NULL WHERE dispatch_id = ? AND status = 'pending'"
        )
        .run(dispatchId)
      return questionIds
    })
  }
}
