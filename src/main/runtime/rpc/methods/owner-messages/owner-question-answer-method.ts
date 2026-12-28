// `ownerMessages.owner.answer`: the owner answers an agent's question from Activity.
import { OwnerMessagesOwnerAnswer } from '#shared/rpc-contract/owner-messages/owner-messages-params'
import { questionNotFound } from '../../../orchestration/db/owner-messages/owner-question-answers'
import { watchEndedProcessAskers } from '../../../orchestration/owner-answers/ended-process-askers-lazy'
import { defineMethod, notShared } from '../../core'
import { ownerOnly } from '../bots/access/caller-gates'
import { answerQuestionAndMailAsker, confirmProcessAsker } from './owner-question-answer-delivery'

export const OWNER_QUESTION_ANSWER_METHODS = [
  defineMethod({
    name: 'ownerMessages.owner.answer',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' } as const,
    params: OwnerMessagesOwnerAnswer,
    handler: async ({ id, revision, text }, context) => {
      ownerOnly(context, 'Only your owner answers questions, in Orca.')
      const asked = context.runtime.parts.orchestration.getOrchestrationDb().ownerMessages.get(id)
      if (!asked || asked.kind !== 'question') {
        throw questionNotFound(id)
      }
      const handTyped = await confirmProcessAsker(context.runtime, asked)
      // Read again: the agent may have reworded or removed it while its process was read.
      const existing =
        context.runtime.parts.orchestration.getOrchestrationDb().ownerMessages.get(id) ?? asked
      const { question, first } = answerQuestionAndMailAsker(
        context.runtime,
        existing,
        text,
        revision
      )
      if (first) {
        context.runtime.parts.mail.notifyOwnerMessagesChanged()
      }
      if (first && handTyped) {
        // Nothing else may tell Orca that a hand-typed asker ended before reading this.
        watchEndedProcessAskers(
          context.runtime,
          context.runtime.parts.orchestration.getOrchestrationDb()
        )
      }
      return { message: question }
    }
  })
]
