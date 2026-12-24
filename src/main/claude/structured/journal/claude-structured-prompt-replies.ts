import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentSessionPromptResponse,
  AgentSessionQuestionAnswer
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { StructuredAgentSessionAdapterStop } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import type { ClaudeSession } from '../claude-structured-session-state'
import { optionAnswerWithDescription } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-option-answer'
import {
  CLAUDE_MCP_ELICITATION_PROMPT_PREFIX,
  claudePromptQuestions,
  isClaudeElicitationReply,
  isClaudePromptRecord,
  readClaudePromptString,
  type ClaudePendingPrompt,
  type ClaudePromptReply
} from '../permissions/claude-prompt-registry'
import { claudeSavedPermissionSummary } from '../permissions/claude-saved-permissions'

/** Keep `cancel` for older cards; it now means dismissal. */
export const CLAUDE_APPROVAL_DECISIONS = [
  'allow',
  'allowForSession',
  'allowAlways',
  'deny',
  'cancel'
] as const
export type ClaudeApprovalDecision = (typeof CLAUDE_APPROVAL_DECISIONS)[number]

function isClaudeMcpElicitationItemId(sessionId: string, itemId: string): boolean {
  const identity = parseAgentJournalItemKey(itemId)
  return (
    identity?.provider === 'orca' &&
    identity.clientMessageId.startsWith(
      `claude-prompt:${sessionId}:${CLAUDE_MCP_ELICITATION_PROMPT_PREFIX}`
    )
  )
}

/** Questions require Stop; approvals and MCP forms can be dismissed without interrupting the
 *  session. A dismissed form tells its MCP server the person cancelled, and Claude carries on. */
export function claudePromptCancelRoute(
  sessions: ReadonlyMap<string, Pick<ClaudeSession, 'prompts'>>
): NonNullable<StructuredAgentSessionAdapterStop['routePromptCancel']> {
  return ({ sessionId, itemId, prompt }) => {
    if (prompt.kind !== 'question') {
      return { kind: 'dismiss' }
    }
    const found = sessions.get(sessionId)?.prompts.find(itemId)
    const isElicitation = found
      ? Boolean(found.prompt.elicitation)
      : isClaudeMcpElicitationItemId(sessionId, itemId)
    return isElicitation ? { kind: 'dismiss' } : { kind: 'stop' }
  }
}

/** Dismissed plans and questions ask Claude to wait rather than revise or ask again; a dismissed
 *  MCP form tells its server the person cancelled. */
export function claudePromptDismissal(prompt: ClaudePendingPrompt): ClaudePromptReply {
  if (prompt.elicitation) {
    return prompt.elicitation.reply(null)
  }
  return {
    behavior: 'deny',
    message:
      prompt.kind === 'question'
        ? 'The user dismissed these questions without answering. End your turn and wait for them.'
        : prompt.subject?.kind === 'plan'
          ? 'The user dismissed this plan without approving it. End your turn and wait for them to say what to change.'
          : 'User denied this action.',
    toolUseID: prompt.toolUseId
  }
}

function toolDismissal(prompt: ClaudePendingPrompt): PermissionResult {
  const reply = claudePromptDismissal(prompt)
  if (isClaudeElicitationReply(reply)) {
    throw new Error(`Claude prompt ${prompt.promptKey} is an MCP form, not a tool call`)
  }
  return reply
}

function isClaudeApprovalDecision(optionId: string): optionId is ClaudeApprovalDecision {
  return CLAUDE_APPROVAL_DECISIONS.some((decision) => decision === optionId)
}

function questionAnswer(prompt: ClaudePendingPrompt, questionId: string, optionId: string): string {
  const decoded = decodeClaudeQuestionOptionId(optionId)
  if (!decoded) {
    return optionId
  }
  const questionIndex = prompt.questionIds.indexOf(questionId)
  if (questionIndex === -1) {
    return optionId
  }
  const choice = /^choice-([1-9]\d*)$/.exec(decoded.answer)
  const optionIndex = choice ? Number(choice[1]) - 1 : -1
  const question = claudePromptQuestions(prompt.input)[questionIndex]
  const options = Array.isArray(question?.options) ? question.options : []
  const option = options[optionIndex]
  const record = isClaudePromptRecord(option) ? option : null
  const label = record ? readClaudePromptString(record.label) : null
  if (decoded.questionId === `q${questionIndex + 1}` && label) {
    return optionAnswerWithDescription(label, record?.description)
  }
  if (decoded.questionId === `q${questionIndex + 1}`) {
    return decoded.answer
  }
  const legacyChoice = options.some(
    (candidate) =>
      isClaudePromptRecord(candidate) && readClaudePromptString(candidate.label) === decoded.answer
  )
  return decoded.questionId === questionId && (legacyChoice || decoded.answer.trim().length > 0)
    ? decoded.answer
    : optionId
}

export function encodeClaudeQuestionOptionId(questionId: string, answer: string): string {
  return `${encodeURIComponent(questionId)}:${encodeURIComponent(answer)}`
}

export function decodeClaudeQuestionOptionId(
  optionId: string
): { questionId: string; answer: string } | null {
  const separator = optionId.indexOf(':')
  if (separator <= 0) {
    return null
  }
  try {
    return {
      questionId: decodeURIComponent(optionId.slice(0, separator)),
      answer: decodeURIComponent(optionId.slice(separator + 1))
    }
  } catch {
    return null
  }
}

/** Claude suggests rules saved to settings files; "Allow for this session" must not persist them. */
function sessionScopedPermission(suggestion: PermissionUpdate): PermissionUpdate {
  return { ...suggestion, destination: 'session' }
}

function approvalResponse(
  prompt: ClaudePendingPrompt,
  optionId: string,
  feedback?: string
): PermissionResult {
  if (!isClaudeApprovalDecision(optionId)) {
    throw new Error(`${optionId} is not a Claude approval decision`)
  }
  const decision = optionId
  if (decision === 'allowAlways') {
    // Only offered when Claude suggested a rule it can save; Claude writes it to that file itself.
    if (prompt.subject?.kind === 'plan' || !claudeSavedPermissionSummary(prompt.suggestions)) {
      throw new Error(`Claude prompt ${prompt.promptKey} has no rule to save`)
    }
    return {
      behavior: 'allow',
      updatedInput: prompt.input,
      updatedPermissions: prompt.suggestions,
      toolUseID: prompt.toolUseId
    }
  }
  if (decision === 'allow' || decision === 'allowForSession') {
    return {
      behavior: 'allow',
      updatedInput: prompt.input,
      ...(decision === 'allowForSession' &&
      prompt.subject?.kind !== 'plan' &&
      prompt.suggestions.length > 0
        ? { updatedPermissions: prompt.suggestions.map(sessionScopedPermission) }
        : {}),
      toolUseID: prompt.toolUseId
    }
  }
  if (decision === 'cancel') {
    return toolDismissal(prompt)
  }
  const plan = prompt.subject?.kind === 'plan'
  return {
    behavior: 'deny',
    message:
      feedback !== undefined
        ? `The user ${plan ? 'asked you to keep planning' : 'denied this action'} and said:\n${feedback}`
        : plan
          ? 'The user asked you to keep planning. Revise the plan and call ExitPlanMode again.'
          : 'User denied this action.',
    toolUseID: prompt.toolUseId
  }
}

function questionResponse(
  prompt: ClaudePendingPrompt,
  grouped: readonly AgentSessionQuestionAnswer[]
): PermissionResult {
  const questions = claudePromptQuestions(prompt.input)
  if (grouped.length !== prompt.questionIds.length) {
    throw new Error(`Grouped answer does not match Claude prompt ${prompt.promptKey}`)
  }
  const answers: Record<string, string | readonly string[]> = {}
  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index]
    const providerQuestionId = prompt.questionIds[index]
    const answer = grouped.find((entry) => entry.questionId === `q${index + 1}`)
    if (!question || !providerQuestionId || !answer) {
      throw new Error(`Grouped answer does not name question ${index + 1}`)
    }
    const selected = answer.optionIds.map((selectedId) =>
      questionAnswer(prompt, providerQuestionId, selectedId)
    )
    const other = answer.other?.trim()
    if (selected.length === 0 && !other) {
      // Claude's own question card leaves a skipped question out of `answers`.
      continue
    }
    if (question.multiSelect === true) {
      answers[providerQuestionId] = [...selected, ...(other ? [other] : [])]
    } else {
      const value = other || selected[0]
      if (!value || selected.length > 1) {
        throw new Error(`Grouped answer is invalid for question ${index + 1}`)
      }
      answers[providerQuestionId] = value
    }
  }
  if (Object.keys(answers).length === 0) {
    throw new Error(
      `Grouped answer leaves every question on Claude prompt ${prompt.promptKey} empty`
    )
  }
  return {
    behavior: 'allow',
    updatedInput: { ...prompt.input, answers },
    toolUseID: prompt.toolUseId
  }
}

/** Validate the reply before committing the answer or mutating the pending prompt. */
export function buildClaudePromptReply(
  prompt: ClaudePendingPrompt,
  response: AgentSessionPromptResponse
): ClaudePromptReply {
  if (prompt.elicitation) {
    return prompt.elicitation.reply(response)
  }
  if (prompt.kind === 'approval') {
    if (response.kind !== 'option') {
      throw new Error(`Claude prompt ${prompt.promptKey} takes a decision, not answers`)
    }
    return approvalResponse(prompt, response.optionId, response.feedback)
  }
  if (response.kind !== 'answers') {
    throw new Error(`Claude prompt ${prompt.promptKey} takes answers, not a decision`)
  }
  return questionResponse(prompt, response.answers)
}
