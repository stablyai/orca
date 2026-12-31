import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption,
  AgentJournalQuestion,
  AgentJournalQuestionItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  formatToolInput,
  truncateToolDetail
} from '../../../../shared/native-chat/tools/native-chat-tool-summary'
import { isPlanApprovalSubject } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { askOptionPreview } from '../../../../shared/native-chat/input/questions/native-chat-ask-option-preview'
import { boundJournalPromptBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import { claudeEditApprovalDetail } from './claude-edit-approval-detail'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import type { ClaudePendingPrompt } from '../permissions/claude-prompt-registry'
import { encodeQuestionOptionId } from '../../../../shared/agent-session/requests/prompts/question-option-id'
import { claudeSavedPermissionSummary } from '../permissions/claude-saved-permissions'

const ALLOW_OPTIONS: readonly AgentJournalPromptOption[] = [
  { id: 'allow', label: 'Allow', intent: 'allow_once' },
  { id: 'allowForSession', label: 'Allow for this session', intent: 'allow_always' }
]

const DENY_OPTION: AgentJournalPromptOption = { id: 'deny', label: 'Deny', intent: 'reject_once' }

/** Allow, Allow for this session, Always allow when Claude suggested a rule it can save, and Deny. */
function approvalOptions(prompt: ClaudePendingPrompt): AgentJournalPromptOption[] {
  const saved = claudeSavedPermissionSummary(prompt.suggestions)
  return [
    ...ALLOW_OPTIONS.map((option) => ({ ...option })),
    ...(saved
      ? [
          {
            id: 'allowAlways',
            label: 'Always allow',
            intent: 'allow_always' as const,
            description: saved
          }
        ]
      : []),
    { ...DENY_OPTION }
  ]
}

const PLAN_APPROVAL_OPTIONS: readonly AgentJournalPromptOption[] = [
  { id: 'allow', label: 'Approve plan', intent: 'allow_once' },
  { id: 'deny', label: 'Keep planning', intent: 'reject_once' }
]

const PENDING = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

export function claudePromptIdentity(input: {
  sessionId: string
  promptKey: string
  questionId?: string
}): AgentJournalItemIdentity {
  const suffix = input.questionId ? `:${input.questionId}` : ''
  return {
    provider: 'orca',
    clientMessageId: `claude-prompt:${input.sessionId}:${input.promptKey}${suffix}`
  }
}

export function claudeApprovalItem(prompt: ClaudePendingPrompt): AgentJournalApprovalItem {
  const planSubject = isPlanApprovalSubject(prompt.subject) ? prompt.subject : null
  const detail =
    (planSubject ? null : claudeEditApprovalDetail(prompt.toolName, prompt.input)) ??
    truncateToolDetail(planSubject?.text ?? formatToolInput(prompt.input))
  return boundJournalPromptBody({
    kind: 'approval',
    title: prompt.title ?? (planSubject ? 'Review proposed plan' : `Allow ${prompt.toolName}?`),
    ...(prompt.displayName ? { displayName: prompt.displayName } : {}),
    ...(planSubject || !prompt.toolName ? {} : { toolName: prompt.toolName }),
    ...(prompt.description ? { description: prompt.description } : {}),
    ...(prompt.decisionReason ? { decisionReason: prompt.decisionReason } : {}),
    ...(prompt.blockedPath ? { blockedPath: prompt.blockedPath } : {}),
    ...(prompt.matchedAskRule ? { matchedAskRule: prompt.matchedAskRule } : {}),
    ...(prompt.subject ? { subject: prompt.subject } : {}),
    ...(prompt.personOnly ? { personOnly: true } : {}),
    // Claude's deny carries a message, so the person's words reach the asking agent as its reason.
    declineFeedback: true,
    detail: detail || null,
    options: planSubject
      ? PLAN_APPROVAL_OPTIONS.map((option) => ({ ...option }))
      : approvalOptions(prompt),
    resolution: { ...PENDING }
  })
}

export type ClaudeQuestionItem = {
  identity: AgentJournalItemIdentity
  body: AgentJournalQuestionItem
}

function questionOptions(
  question: Record<string, unknown>,
  questionAddress: string
): AgentJournalPromptOption[] {
  if (!Array.isArray(question.options)) {
    return []
  }
  // Claude draws previews only on single-select questions.
  const singleSelect = question.multiSelect !== true
  return question.options.flatMap((value, index) => {
    const option = claudeRecord(value)
    const label = claudeText(option?.label)
    const description = claudeText(option?.description)
    const preview = singleSelect ? askOptionPreview(option) : null
    return label
      ? [
          {
            id: encodeQuestionOptionId(questionAddress, `choice-${index + 1}`),
            label,
            ...(description ? { description } : {}),
            ...(preview ? { preview } : {})
          }
        ]
      : []
  })
}

export function claudeQuestionItems(input: {
  sessionId: string
  prompt: ClaudePendingPrompt
}): ClaudeQuestionItem[] {
  const values = Array.isArray(input.prompt.input.questions) ? input.prompt.input.questions : []
  const questions = values.flatMap((value, index): AgentJournalQuestion[] => {
    const question = claudeRecord(value)
    const questionAddress = `q${index + 1}`
    const text = claudeText(question?.question) ?? claudeText(question?.header)
    const header = claudeText(question?.header)
    return question && input.prompt.questionIds[index] && text
      ? [
          {
            id: questionAddress,
            question: text,
            ...(header ? { header } : {}),
            options: questionOptions(question, questionAddress),
            multiSelect: question.multiSelect === true,
            freeTextQuestionId: questionAddress,
            // Claude takes answers that leave a question out, as its own question card sends.
            skippable: true
          }
        ]
      : []
  })
  if (questions.length === 0) {
    return []
  }
  const legacyCompatible = questions.length === 1 && questions[0]?.multiSelect === false
  const first = questions[0]!
  return [
    {
      identity: claudePromptIdentity({
        sessionId: input.sessionId,
        promptKey: input.prompt.promptKey
      }),
      body: boundJournalPromptBody({
        kind: 'question',
        question: first.question,
        options: legacyCompatible ? first.options : [],
        ...(legacyCompatible ? { freeTextQuestionId: first.freeTextQuestionId } : {}),
        questions,
        resolution: { ...PENDING }
      })
    }
  ]
}
