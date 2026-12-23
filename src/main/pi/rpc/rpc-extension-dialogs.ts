import type { AgentSessionPromptResponse } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalPromptOption } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderTimelineRequestBody } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcDialogSchema, piRpcToolApprovalRequestSchema } from './rpc-protocol'

const pendingResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

export type PiRpcDialogResponseType = 'extension_ui_response' | 'tool_approval_response'

export type PiRpcDialogPresentation = {
  id: string | number
  responseType?: PiRpcDialogResponseType
  timeoutMs?: number
  body: ProviderTimelineRequestBody
  reply: (response: AgentSessionPromptResponse | null) => Record<string, unknown>
}

function toolApprovalPresentation(
  request: {
    id: string | number
    toolName: string
    title?: string
    message?: string
    description?: string
    detail?: string
    command?: string
    path?: string
    diff?: string
    allowAlways?: boolean
    timeout?: number
  },
  responseType: PiRpcDialogResponseType
): PiRpcDialogPresentation {
  const options: AgentJournalPromptOption[] = [
    { id: 'allow_once', label: 'Allow once', intent: 'allow_once' },
    ...(request.allowAlways === false
      ? []
      : [{ id: 'allow_always', label: 'Allow always', intent: 'allow_always' as const }]),
    { id: 'reject_once', label: 'Reject', intent: 'reject_once' }
  ]
  const validOptionIds = new Set(options.map((option) => option.id))
  const description = request.description ?? request.command
  const detail = request.detail ?? request.diff ?? request.message ?? null
  return {
    id: request.id,
    responseType,
    ...(request.timeout !== undefined ? { timeoutMs: request.timeout } : {}),
    body: {
      kind: 'approval',
      title: request.title ?? `Approve ${request.toolName}`,
      toolName: request.toolName,
      ...(description ? { description } : {}),
      ...(request.path ? { blockedPath: request.path } : {}),
      detail,
      options,
      resolution: pendingResolution
    },
    reply: (response) => {
      if (response === null) {
        return { cancelled: true, decision: 'reject_once', approved: false }
      }
      if (response.kind !== 'option' || !validOptionIds.has(response.optionId)) {
        throw new Error('Tool approval must select an offered option')
      }
      return {
        decision: response.optionId,
        approved: response.optionId !== 'reject_once'
      }
    }
  }
}

/** Terminal decoration is deliberately absent from the chat projection. */
export function piRpcDialogPresentation(value: unknown): PiRpcDialogPresentation | null {
  const toolApproval = piRpcToolApprovalRequestSchema.safeParse(value)
  if (toolApproval.success) {
    return toolApprovalPresentation(toolApproval.data, 'tool_approval_response')
  }
  const parsed = piRpcDialogSchema.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const dialog = parsed.data
  if (dialog.method === 'tool_approval') {
    return toolApprovalPresentation(dialog, 'extension_ui_response')
  }
  if (dialog.method === 'confirm') {
    return {
      id: dialog.id,
      ...(dialog.timeout !== undefined ? { timeoutMs: dialog.timeout } : {}),
      body: {
        kind: 'approval',
        title: dialog.title,
        detail: dialog.message ?? null,
        options: [
          { id: 'yes', label: 'Yes', intent: 'allow_once' },
          { id: 'no', label: 'No', intent: 'reject_once' }
        ],
        resolution: pendingResolution
      },
      reply: (response) => {
        if (response === null) {
          return { cancelled: true }
        }
        if (response.kind !== 'option' || !['yes', 'no'].includes(response.optionId)) {
          throw new Error('Confirmation must select an offered option')
        }
        return { confirmed: response.optionId === 'yes' }
      }
    }
  }
  const questionId = String(dialog.id)
  const options =
    dialog.method === 'select'
      ? dialog.options.map((label, index) => ({
          id: `option-${index}`,
          label: label || 'Empty value'
        }))
      : []
  return {
    id: dialog.id,
    ...(dialog.timeout !== undefined ? { timeoutMs: dialog.timeout } : {}),
    body: {
      kind: 'question',
      question: [dialog.title, dialog.message].filter((text) => text !== undefined).join('\n\n'),
      options,
      resolution: pendingResolution,
      ...(dialog.method === 'select'
        ? {}
        : {
            freeTextQuestionId: questionId,
            freeTextInput: {
              allowEmpty: true,
              ...(dialog.method === 'editor'
                ? { multiline: true, initialValue: dialog.prefill ?? '' }
                : {}),
              // Pi sends "" for no hint; drop it so the card shows its default.
              ...(dialog.placeholder ? { placeholder: dialog.placeholder } : {})
            }
          })
    },
    reply: (response) => {
      if (response === null) {
        return { cancelled: true }
      }
      if (response.kind !== 'answers' || response.answers.length !== 1) {
        throw new Error('Dialog requires one answer')
      }
      const answer = response.answers[0]
      if (dialog.method === 'select') {
        const selected = options.findIndex((option) => option.id === answer.optionIds[0])
        if (answer.optionIds.length !== 1 || answer.other !== undefined || selected === -1) {
          throw new Error('Selection must choose an offered option')
        }
        return { value: dialog.options[selected] }
      }
      if (
        answer.questionId !== questionId ||
        answer.optionIds.length !== 0 ||
        answer.other === undefined
      ) {
        throw new Error('Dialog requires a text answer')
      }
      return { value: answer.other }
    }
  }
}
