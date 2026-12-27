import { OrchestrationStore } from '../db/orchestration-store'
import {
  importedAnswerSenderSnapshot,
  readAnswerSenderRelayReport
} from '../mailbox/senders/answer-sender-relay-report'
import { isPairedSenderUnverified } from '#shared/orchestration/mailbox/sender-verification'
import { OrchestrationError } from '../orchestration-error'
import type { OrchestrationDb } from '../db/orchestration-db'

type RemoteAnswerParams = {
  messageId: string
  dispatchId: string
  answerMessageId: string
  body: string
  senderKnown?: boolean
  answerSenderReport?: unknown
}

function classifyRemoteQuestion(
  db: OrchestrationDb,
  params: RemoteAnswerParams
): 'settled' | 'writable' {
  const question = db.remoteQuestions.getRemoteQuestion(params.messageId)
  if (!question || question.dispatch_id !== params.dispatchId) {
    throw new OrchestrationError(
      'question_not_found',
      `Remote Question ${params.messageId} was not found.`
    )
  }
  if (question.status === 'answered') {
    if (
      question.answer_message_id !== params.answerMessageId ||
      question.answer_body !== params.body
    ) {
      throw new OrchestrationError(
        'answer_conflict',
        `Remote Question ${params.messageId} already has a different answer.`
      )
    }
    return 'settled'
  }
  // Refuse closed questions explicitly; a guarded no-op UPDATE could otherwise look stored.
  if (question.status === 'closed') {
    throw new OrchestrationError(
      'question_not_found',
      `Remote Question ${params.messageId} is closed.`
    )
  }
  return 'writable'
}

/** The answer is the worker's Dispatch mail on its execution host, as at a local Run home. */
function storeRemoteAnswerMail(
  db: OrchestrationDb,
  params: RemoteAnswerParams,
  fresh: boolean
): void {
  const homeRunId = db.remoteAttachments.getRemoteDispatchAttachment(params.dispatchId)?.home_run_id
  if (!homeRunId) {
    return
  }
  const existing = db.inbox.getMessageById(params.answerMessageId)
  if (existing) {
    if (
      existing.run_id !== homeRunId ||
      existing.from_handle !== `run:${homeRunId}` ||
      existing.to_handle !== `dispatch:${params.dispatchId}` ||
      existing.subject !== 'Re: Question' ||
      existing.body !== params.body ||
      existing.thread_id !== params.messageId ||
      existing.type !== 'status'
    ) {
      throw new OrchestrationError(
        'request_mismatch',
        'The remote answer conflicts with an existing message.'
      )
    }
    return
  }
  // A replay cannot enrich a previously accepted answer that lacked an event snapshot.
  db.messages.insertMessage({
    id: params.answerMessageId,
    runId: homeRunId,
    from: `run:${homeRunId}`,
    senderUnverified: isPairedSenderUnverified(
      params.senderKnown,
      `run:${homeRunId}`,
      readAnswerSenderRelayReport(params.answerSenderReport)
    ),
    to: `dispatch:${params.dispatchId}`,
    subject: 'Re: Question',
    answerSenderSnapshot: fresh
      ? importedAnswerSenderSnapshot(params.answerSenderReport, `run:${homeRunId}`)
      : undefined,
    body: params.body,
    threadId: params.messageId,
    replyTo: params.messageId
  })
}

export class RemoteQuestionStore extends OrchestrationStore {
  getRemoteQuestion(messageId: string):
    | {
        message_id: string
        dispatch_id: string
        status: 'pending' | 'answered' | 'closed'
        answer_message_id: string | null
        answer_body: string | null
      }
    | undefined {
    return this.db.prepare('SELECT * FROM remote_questions WHERE message_id = ?').get(messageId) as
      | {
          message_id: string
          dispatch_id: string
          status: 'pending' | 'answered' | 'closed'
          answer_message_id: string | null
          answer_body: string | null
        }
      | undefined
  }

  answerRemoteQuestion(params: RemoteAnswerParams): void {
    return this.notifyCrewAfter('answerRemoteQuestion', params, () => {
      this.db.exec('SAVEPOINT remote_answer_mail')
      try {
        const fresh = classifyRemoteQuestion(this.orchestration, params) !== 'settled'
        if (fresh) {
          const updated = this.db
            .prepare(`UPDATE remote_questions
        SET status = 'answered', answer_message_id = ?, answer_body = ?, answered_at = datetime('now')
        WHERE message_id = ? AND status = 'pending'`)
            .run(params.answerMessageId, params.body, params.messageId)
          if (
            updated.changes === 0 &&
            classifyRemoteQuestion(this.orchestration, params) !== 'settled'
          ) {
            throw new OrchestrationError(
              'answer_conflict',
              'The remote answer could not be stored.'
            )
          }
        }
        storeRemoteAnswerMail(this.orchestration, params, fresh)
        this.db.exec('RELEASE remote_answer_mail')
      } catch (error) {
        this.db.exec('ROLLBACK TO remote_answer_mail')
        this.db.exec('RELEASE remote_answer_mail')
        throw error
      }
    })
  }

  setRemoteWorkerImportSequence(dispatchId: string, sequence: number): void {
    this.db
      .prepare(
        `UPDATE remote_dispatch_attachments
       SET to_worker_imported_sequence = ?, updated_at = datetime('now')
       WHERE dispatch_id = ? AND to_worker_imported_sequence < ?`
      )
      .run(sequence, dispatchId, sequence)
  }

  registerFederatedQuestion(params: {
    messageId: string
    runId: string
    dispatchId: string
  }): void {
    return this.notifyCrewAfter('registerFederatedQuestion', params, () => {
      this.orchestration.workerDockSources.changedDispatchProgress(params.dispatchId)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO question_threads (
         message_id, run_id, dispatch_id, asker_handle
       ) VALUES (?, ?, ?, ?)`
        )
        .run(params.messageId, params.runId, params.dispatchId, `dispatch:${params.dispatchId}`)
    })
  }
}
