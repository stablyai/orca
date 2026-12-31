import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { AcpRpcError } from '../transport/acp-errors'
import {
  acpFormElicitationPresentation,
  acpFormShowsEveryField
} from '../requests/acp-form-elicitation'
import { unsupportedForm } from '../requests/acp-form-field-choices'
import { acpUrlElicitationPresentation } from '../requests/acp-url-elicitation'
import {
  pendingAcpResolution,
  type AcpRequestPresentation,
  type AcpRequestSettlement
} from './acp-dialect'

const questionRequestSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    toolCallId: z.string(),
    questions: z
      .array(
        z.object({
          question: z.string(),
          multiSelect: z.boolean().nullish(),
          options: z.array(z.object({ label: z.string(), description: z.string().optional() }))
        })
      )
      .min(1)
  })
)
const planRequestSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    toolCallId: z.string(),
    planContent: z.string().nullish()
  })
)

function questionRequest(params: unknown): AcpRequestPresentation {
  const parsed = questionRequestSchema.safeParse(params)
  if (!parsed.success) {
    throw new AcpRpcError(-32602, 'Invalid agent question request')
  }
  const questions = parsed.data.questions.map((question, index) => ({
    id: `q${index + 1}`,
    question: question.question,
    multiSelect: question.multiSelect ?? false,
    options: question.options.map((option, optionIndex) => ({
      id: `o${optionIndex + 1}`,
      label: option.label,
      ...(option.description === undefined ? {} : { description: option.description })
    })),
    freeTextQuestionId: `q${index + 1}`,
    // Grok takes answers that leave a question out, as its own question card sends.
    skippable: true as const
  }))
  const body = {
    kind: 'question' as const,
    question: questions[0]!.question,
    options: questions[0]!.options,
    questions,
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (response === null) {
        return { outcome: 'cancelled' }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      const choices = answers?.map((answer) =>
        answer.optionIds.length > 0
          ? { questionId: answer.questionId, optionIds: answer.optionIds }
          : answer
      )
      if (!answers || !choices || !isValidAgentSessionQuestionAnswers(questions, choices)) {
        throw new AcpRpcError(-32602, 'Question answer does not match the offered questions')
      }
      return {
        outcome: 'accepted',
        answers: Object.fromEntries(
          questions.flatMap((question) => {
            const answer = answers.find((entry) => entry.questionId === question.id)!
            const values = answer.optionIds.map(
              (id) => question.options.find((option) => option.id === id)!.label
            )
            if (values.length === 0 && answer.other?.trim()) {
              values.push('Other')
            }
            // Grok's own question card leaves a skipped question out of `answers`.
            return values.length === 0
              ? []
              : [[question.question, question.multiSelect ? values : values[0]]]
          })
        ),
        ...(answers.some((answer) => answer.other?.trim())
          ? {
              annotations: Object.fromEntries(
                questions.flatMap((question) => {
                  const notes = answers
                    .find((answer) => answer.questionId === question.id)
                    ?.other?.trim()
                  return notes ? [[question.question, { notes }]] : []
                })
              )
            }
          : {})
      }
    }
  }
}

const mcpElicitSchema = lazyZodSchema(() =>
  z.looseObject({ serverName: z.string(), message: z.string() })
)
const formReplySchema = lazyZodSchema(() =>
  z.object({ action: z.string(), content: z.unknown().optional() })
)

/** An MCP server's `elicitation/create` that Grok forwards: a URL to open, or a form to fill. */
function mcpElicitRequest(params: unknown): AcpRequestPresentation {
  const parsed = mcpElicitSchema.safeParse(params)
  if (!parsed.success) {
    throw new AcpRpcError(-32602, 'Invalid MCP elicitation request')
  }
  const { serverName, message } = parsed.data
  // Name the server, since the request is its, not Grok's.
  const named = { ...parsed.data, message: serverName ? `${serverName}: ${message}` : message }
  if (parsed.data.mode === 'url') {
    return acpUrlElicitationPresentation(named, (action) => ({ outcome: action }))
  }
  const form = acpFormElicitationPresentation(named)
  if (!acpFormShowsEveryField(named, form)) {
    throw unsupportedForm()
  }
  return {
    ...form,
    // Grok reads the same answer under `outcome` rather than ACP's `action`.
    reply: (response) => {
      const { action, content } = formReplySchema.parse(form.reply(response))
      return { outcome: action, ...(content === undefined ? {} : { content }) }
    }
  }
}

const PLAN_SHOWN_FEEDBACK =
  'Orca showed your plan to the user. Stop here and wait for their feedback or a request to implement it in a later turn.'

// Show the plan and abandon its approval gate so Grok waits for later user instructions.
function settlePlanRequest(params: unknown): AcpRequestSettlement {
  const parsed = planRequestSchema.safeParse(params)
  if (!parsed.success) {
    throw new AcpRpcError(-32602, 'Invalid agent plan request')
  }
  return {
    reply: { outcome: 'abandoned', feedback: PLAN_SHOWN_FEEDBACK },
    plan: parsed.data.planContent?.trim() || 'The agent exited plan mode without writing a plan.'
  }
}

export function grokSettleRequest(
  method: string,
  params: unknown
): AcpRequestSettlement | undefined {
  return ['_x.ai/exit_plan_mode', 'x.ai/exit_plan_mode'].includes(method)
    ? settlePlanRequest(params)
    : undefined
}

export function grokRequest(method: string, params: unknown): AcpRequestPresentation | undefined {
  if (['_x.ai/ask_user_question', 'x.ai/ask_user_question'].includes(method)) {
    return questionRequest(params)
  }
  if (['_x.ai/mcp/elicit', 'x.ai/mcp/elicit'].includes(method)) {
    return mcpElicitRequest(params)
  }
  return undefined
}
