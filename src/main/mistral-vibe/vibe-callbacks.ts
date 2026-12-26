import { MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS } from '../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import type { AcpAgentConnectionOptions } from '../acp/process/acp-agent-connection'
import type { AcpRequestContext } from '../acp/transport/acp-json-rpc-peer'
import type { PermissionOption } from '../acp/generated/acp-protocol.generated'
import { answerAcpPermission } from '../acp/protocol/acp-permission-requests'
import {
  vibeObject,
  vibeObjects,
  vibeString,
  type VibeObject
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

export async function answerVibeCallback(
  callback: VibeObject,
  rootSessionId: string,
  context: AcpRequestContext,
  options: AcpAgentConnectionOptions,
  request: (method: string, params: unknown) => Promise<unknown>
): Promise<unknown> {
  const detail = vibeObject(callback.detail)
  const callbackId = vibeString(callback.callbackId)
  let output: unknown
  if (detail.kind === 'approval') {
    const effect = vibeObject(detail.effect)
    const choices = Array.isArray(detail.choices)
      ? detail.choices.map(vibeString)
      : ['approve', 'deny']
    const answer = await answerAcpPermission(
      {
        sessionId: rootSessionId,
        toolCall: {
          toolCallId: String(detail.relatedEntryId ?? callback.id),
          title: vibeString(callback.title),
          rawInput: effect.input ?? effect
        },
        options: choices.flatMap<PermissionOption>((choice) =>
          choice === 'approve'
            ? [{ optionId: choice, name: 'Allow once', kind: 'allow_once' }]
            : choice === 'approve_for_session'
              ? [{ optionId: choice, name: 'Allow for this session', kind: 'allow_always' }]
              : choice === 'deny'
                ? [{ optionId: choice, name: 'Deny', kind: 'reject_once' }]
                : []
        )
      },
      context,
      options.onPermission,
      (message) => options.onDiagnostic?.(message)
    )
    output = {
      type: 'approval',
      decision: { type: answer.outcome.outcome === 'selected' ? answer.outcome.optionId : 'deny' }
    }
  } else if (detail.kind === 'user_input') {
    const questions = vibeObjects(vibeObject(detail.request).questions)
    const properties: VibeObject = {}
    questions.forEach((question, index) => {
      const key = `question_${index}`
      const choices = vibeObjects(question.options).map((choice, option) => ({
        const: `option_${option}`,
        title: `${vibeString(choice.label)}${choice.recommended ? ' (Recommended)' : ''}`,
        description: choice.description
      }))
      if (!question.hideOther) {
        choices.push({ const: 'other', title: 'Other', description: undefined })
      }
      properties[key] = question.multiSelect
        ? {
            type: 'array',
            title: question.question,
            description: question.context,
            items: { anyOf: choices }
          }
        : {
            type: 'string',
            title: question.question,
            description: question.context,
            oneOf: choices
          }
      if (!question.hideOther) {
        properties[`${key}_other`] = { type: 'string', title: 'Other' }
      }
    })
    const answer =
      questions.length <= MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS && options.onRequest
        ? vibeObject(
            await options.onRequest(
              'elicitation/create',
              {
                sessionId: rootSessionId,
                mode: 'form',
                message: callback.title,
                requestedSchema: {
                  type: 'object',
                  properties,
                  required: questions.map((_, index) => `question_${index}`)
                }
              },
              context
            )
          )
        : { action: 'cancel' }
    const values = vibeObject(answer.content ?? {})
    output = {
      type: 'user_input',
      result: {
        cancelled: answer.action !== 'accept',
        answers:
          answer.action !== 'accept'
            ? []
            : questions.map((question, index) => {
                const selected = values[`question_${index}`]
                const other = values[`question_${index}_other`]
                const choices = vibeObjects(question.options)
                const labels = (Array.isArray(selected) ? selected : [selected]).flatMap(
                  (value) => {
                    const index =
                      typeof value === 'string' && /^option_\d+$/.test(value)
                        ? Number(value.slice(7))
                        : -1
                    return index >= 0 && choices[index] ? [vibeString(choices[index].label)] : []
                  }
                )
                return {
                  question: question.question,
                  answer: [...labels, ...(typeof other === 'string' && other ? [other] : [])].join(
                    ', '
                  ),
                  isOther: Boolean(other)
                }
              })
      }
    }
  } else {
    throw new Error('Unsupported Vibe callback kind')
  }
  await request('callback/result', {
    sessionId: callback.sessionId,
    result: { callbackId, output }
  })
  return { callbackId, accepted: true }
}
