import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { legacyAgentSessionQuestionAnswers } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { AcpRpcError } from '../transport/acp-errors'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import {
  ACP_FORM_ELICITATION_METHOD,
  acpFormElicitationPresentation
} from '../requests/acp-form-elicitation'
import { pendingAcpResolution, type AcpRequestPresentation } from './acp-dialect'

// The server's question forms open with only a count; each field's title is the real question.
const QUESTION_FORM_MESSAGE = /^The agent has (?:a question|\d+ questions)\.$/
const formMessageSchema = lazyZodSchema(() =>
  z.looseObject({ mode: z.literal('form'), message: z.string() })
)

export function antigravityQuestionForm(
  method: string,
  params: unknown
): AcpRequestPresentation | undefined {
  if (method !== ACP_FORM_ELICITATION_METHOD) {
    return undefined
  }
  const form = formMessageSchema.safeParse(params).data
  return form && QUESTION_FORM_MESSAGE.test(form.message)
    ? acpFormElicitationPresentation({ ...form, message: '' })
    : undefined
}

// Formless servers ask via interaction_ permissions; never auto-approve them, even in yolo mode.
export function antigravityQuestionRequest(
  method: string,
  params: unknown
): AcpRequestPresentation | undefined {
  const request =
    method === 'session/request_permission' ? readAcpPermissionRequest(params, () => {}) : null
  if (!request?.toolCall.toolCallId.startsWith('interaction_')) {
    return undefined
  }
  const body = {
    kind: 'question' as const,
    question: request.toolCall.title ?? 'Question',
    options: request.options.map((option) => ({ id: option.optionId, label: option.name })),
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      const [answer] = answers ?? []
      const optionId = answer?.optionIds[0]
      // The server accepts one offered choice and no free text.
      if (
        answers?.length !== 1 ||
        answer?.optionIds.length !== 1 ||
        answer.other?.trim() ||
        !body.options.some((option) => option.id === optionId)
      ) {
        throw new AcpRpcError(-32602, 'Question answer must choose one offered option')
      }
      return { outcome: { outcome: 'selected', optionId } }
    }
  }
}
