import {
  supportsStructuredAgentSessionQuestionAnswers,
  supportsStructuredAgentSessionQuestionAnswerNotes,
  supportsStructuredAgentSessionPromptCancel
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  agentSessionPromptQuestions,
  foldAgentSessionPickIntoNote,
  isAgentSessionPickWithNote,
  legacyAgentSessionSelectedOptionId,
  type AgentSessionPromptResponse
} from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentSessionPromptResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { StructuredAgentSessionAction } from '../session/structured/writes/use-structured-agent-session-mutate'

export async function respondToStructuredAgentSessionPrompt({
  item,
  response,
  action
}: {
  item: StructuredPromptItem
  response: AgentSessionPromptResponse
  action: StructuredAgentSessionAction | null
}): Promise<AgentSessionPromptResult | null> {
  if (!action) {
    return null
  }
  const { body } = item
  const answers = response.kind === 'answers' ? response.answers : []
  const promptTarget = { itemId: item.itemId, expectedRevision: item.revision }
  let fields: Record<string, unknown>
  if (response.kind === 'option') {
    fields = {
      ...promptTarget,
      optionId: response.optionId,
      ...(response.feedback !== undefined ? { feedback: response.feedback } : {})
    }
  } else {
    // Files were offered only by a host that takes them, so a failed probe must not drop them.
    // Negotiated before mutate fingerprints the call: older hosts reject the strict field.
    const structured =
      answers.some((answer) => answer.attachments?.length) ||
      (await supportsStructuredAgentSessionQuestionAnswers(action.target))
    const questions = body.kind === 'question' ? agentSessionPromptQuestions(body) : []
    const pickedWithNote = answers.some((answer) =>
      isAgentSessionPickWithNote(
        questions.find((entry) => entry.id === answer.questionId),
        answer
      )
    )
    // The packed optionId of a lone question has no room for a note beside its pick.
    const keepsNote =
      pickedWithNote &&
      structured &&
      (await supportsStructuredAgentSessionQuestionAnswerNotes(action.target))
    const sent = keepsNote ? answers : foldAgentSessionPickIntoNote(questions, answers)
    if (structured) {
      fields = { ...promptTarget, answers: sent }
    } else {
      const optionId =
        body.kind === 'question' ? legacyAgentSessionSelectedOptionId(body, sent) : null
      if (optionId === null) {
        return null
      }
      fields = { ...promptTarget, optionId }
    }
  }
  return action.mutate<AgentSessionPromptResult>(
    body.kind === 'approval' ? 'agentSession.respondToApproval' : 'agentSession.respondToQuestion',
    `agentSession.respondTo:${body.kind}`,
    fields
  )
}

export async function cancelStructuredAgentSessionPrompt(
  action: StructuredAgentSessionAction | null,
  turnId: string | undefined,
  prompt?: { itemId: string; expectedRevision: number }
) {
  if (!action) {
    return null
  }
  const promptTarget = prompt && { ...prompt }
  const promptSupported =
    promptTarget !== undefined && (await supportsStructuredAgentSessionPromptCancel(action.target))
  // Naming neither the card nor a turn would stop the whole chat.
  if (promptTarget && !promptSupported && !turnId) {
    return null
  }
  return action.mutate('agentSession.cancel', 'agentSession.cancel', {
    ...(turnId ? { turnId } : {}),
    ...(promptSupported ? { prompt: promptTarget } : {})
  })
}
