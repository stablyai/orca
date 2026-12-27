// `ownerMessages.owner.answer`: the owner answers an agent's question from Activity.
import { OwnerMessagesOwnerAnswer } from '#shared/rpc-contract/owner-messages/owner-messages-params'
import { questionNotFound } from '../../../orchestration/db/owner-messages/owner-question-answers'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { answerQuestionAndMailAsker } from './owner-question-answer-delivery'

export const OWNER_QUESTION_ANSWER_METHODS = [
  defineMethod({
    name: 'ownerMessages.owner.answer',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' } as const,
    params: OwnerMessagesOwnerAnswer,
    handler: ({ id, revision, text }, context) => {
      ownerOnly(context, 'Only your owner answers questions, in Orca.')
      const existing = context.runtime.getOrchestrationDb().ownerMessages.get(id)
      if (!existing || existing.kind !== 'question') {
        throw questionNotFound(id)
      }
      const { question, first } = answerQuestionAndMailAsker(
        context.runtime,
        existing,
        text,
        revision
      )
      if (first) {
        context.runtime.parts.mail.notifyOwnerMessagesChanged()
      }
      return { message: question }
    }
  })
]
