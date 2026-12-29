import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { OrchestrationError } from '../../orchestration-error'
import { OrchestrationStore } from '../orchestration-store'
import { withdrawLaunchAnswers, type EndedLaunch } from './owner-answer-withdrawal'

export function questionChanged(question: OwnerMessage): OrchestrationError {
  return new OrchestrationError(
    'question_changed',
    `Question ${question.id} changed while you were answering it. Read it again, then answer.`,
    { effectsApplied: false, questionId: question.id, revision: question.revision }
  )
}

export function questionNotFound(id: string): OrchestrationError {
  return new OrchestrationError('question_not_found', `No question ${id} was found.`, {
    effectsApplied: false
  })
}

export class OwnerQuestionAnswerStore extends OrchestrationStore {
  answer(
    id: string,
    text: string,
    revision: number,
    mailId: string | null
  ): { question: OwnerMessage; first: boolean } {
    const now = Date.now()
    const claimed = this.db
      .prepare(
        `UPDATE owner_messages
         SET state = 'answered', answer_text = ?, answer_mail_id = ?, answer_read_at = NULL,
             updated_at = ?, closed_at = ?, closed_by = 'owner'
         WHERE id = ? AND kind = 'question' AND state = 'open' AND revision = ?`
      )
      .run(text, mailId, now, now, id, revision)
    const question = this.orchestration.ownerMessages.get(id)
    if (!question || question.kind !== 'question') {
      throw questionNotFound(id)
    }
    if (claimed.changes === 1) {
      return { question, first: true }
    }
    if (question.state === 'open') {
      throw questionChanged(question)
    }
    if (
      question.state === 'answered' &&
      question.answerText === text &&
      question.revision === revision
    ) {
      return { question, first: false }
    }
    throw new OrchestrationError(
      'answer_conflict',
      `Question ${id} is already ${question.state}${question.answerText ? ` with answer: ${question.answerText}` : ''}.`,
      { questionId: id, state: question.state, answer: question.answerText }
    )
  }

  noteRead(ids: readonly string[]): void {
    this.db
      .prepare(
        `UPDATE owner_messages SET answer_read_at = ?
         WHERE id IN (SELECT value FROM json_each(?)) AND state <> 'open'
           AND answer_mail_id IS NOT NULL AND answer_read_at IS NULL`
      )
      .run(Date.now(), JSON.stringify(ids))
  }

  withdrawLaunch(launch: EndedLaunch): number {
    return withdrawLaunchAnswers(this.orchestration, launch)
  }
}
