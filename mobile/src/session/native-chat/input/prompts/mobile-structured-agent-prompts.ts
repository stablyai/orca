import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import { agentSessionPromptQuestions } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { chatApprovalFromJournal } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { approvalDeclineOptionId } from '#shared/agent-session/requests/prompts/agent-session-approval-decline'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import type { NativeChatApprovalJournalSay } from '#shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { mobileNativeChatPromptDraftKey } from './mobile-native-chat-prompt-drafts'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import type { MobileChatQuestion } from './mobile-native-chat-question'

export type StructuredApprovalItem = AgentJournalRenderItem & {
  body: Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>
}

export type StructuredQuestionItem = AgentJournalRenderItem & {
  body: Extract<AgentJournalRenderItem['body'], { kind: 'question' }>
}

type StructuredPromptResponseTarget = {
  itemId: string
  expectedRevision: number
  optionId: string
}

type PromptTokenPayload = {
  kind: 'approval'
  itemId: string
  revision: number
  optionId: string
}

const STRUCTURED_PROMPT_TOKEN_PREFIX = 'structured-agent-prompt:'

function encodePromptToken(payload: PromptTokenPayload): string {
  return `${STRUCTURED_PROMPT_TOKEN_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`
}

function decodePromptToken(value: string): PromptTokenPayload | null {
  if (!value.startsWith(STRUCTURED_PROMPT_TOKEN_PREFIX)) {
    return null
  }
  try {
    const decoded = JSON.parse(
      decodeURIComponent(value.slice(STRUCTURED_PROMPT_TOKEN_PREFIX.length))
    ) as Record<string, unknown>
    if (
      typeof decoded.itemId !== 'string' ||
      typeof decoded.revision !== 'number' ||
      !Number.isFinite(decoded.revision)
    ) {
      return null
    }
    if (decoded.kind === 'approval' && typeof decoded.optionId === 'string') {
      return {
        kind: decoded.kind,
        itemId: decoded.itemId,
        revision: decoded.revision,
        optionId: decoded.optionId
      }
    }
  } catch {
    return null
  }
  return null
}

export type StructuredPermissionContext = {
  agent?: string | null
  agentName?: string
  appendComposerText?: unknown
  hostSupport?: { promptCancel?: boolean } | null
  /** The chat on its host, which keeps a note typed on the card. */
  sessionKey?: string
}

function promptDraftKey(
  sessionKey: string | undefined,
  { itemId, revision }: AgentJournalRenderItem
): { draftKey?: string } {
  return sessionKey === undefined
    ? {}
    : { draftKey: mobileNativeChatPromptDraftKey(sessionKey, itemId, revision) }
}

export function projectStructuredPermission(
  prompt: StructuredApprovalItem | null,
  say: NativeChatApprovalJournalSay,
  context?: string | StructuredPermissionContext | null
): MobileChatPermission | null {
  if (prompt?.body.kind !== 'approval') {
    return null
  }
  const approval = chatApprovalFromJournal(prompt.body, say)
  const agent = typeof context === 'string' ? context : context?.agent
  const replyAgent =
    typeof context === 'string' ? context : context?.appendComposerText ? context.agent : null
  // Only a chat's own card offers the reply field, which names its agent.
  const optionId = replyAgent ? approvalDeclineOptionId(prompt.body) : null
  const { sessionKey, agentName } = (typeof context === 'object' && context) || {}
  // Claude and Pi prompt-cancel routes only dismiss approvals without stopping the turn.
  const cancelDismissesOnly =
    typeof context === 'object' &&
    context?.hostSupport?.promptCancel === true &&
    (agent === 'claude' || agent === 'claude-agent-teams' || agent === 'pi')
  return {
    ...approval,
    prompt: { itemId: prompt.itemId, expectedRevision: prompt.revision },
    subagentId: agentJournalItemSubagentId(prompt),
    // Each option sends its id, wrapped with the prompt it was picked on.
    options: approval.options.map((option) => ({
      ...option,
      send: encodePromptToken({
        kind: 'approval',
        itemId: prompt.itemId,
        revision: prompt.revision,
        optionId: option.send
      })
    })),
    ...(replyAgent && optionId !== null
      ? { declineWords: { optionId, agentLabel: agentName ?? mobileTuiAgentLabel(replyAgent) } }
      : {}),
    ...(cancelDismissesOnly ? { cancelDismissesOnly: true as const } : {}),
    ...promptDraftKey(sessionKey, prompt)
  }
}

export function projectStructuredQuestion(
  prompt: StructuredQuestionItem | null,
  sessionKey?: string
): MobileChatQuestion | null {
  if (prompt?.body.kind !== 'question') {
    return null
  }
  // As desktop draws it: every structured question on the stepped card, answered per question.
  return {
    question: prompt.body.question,
    prompt: { itemId: prompt.itemId, expectedRevision: prompt.revision },
    subagentId: agentJournalItemSubagentId(prompt),
    questions: agentSessionPromptQuestions(prompt.body),
    ...promptDraftKey(sessionKey, prompt)
  }
}

/** The journal option an approval card's response token names; null for a terminal reply. */
export function structuredApprovalOptionId(response: string): string | null {
  const token = decodePromptToken(response)
  return token?.kind === 'approval' ? token.optionId : null
}

export function structuredApprovalResponseTarget(
  response: string,
  currentPrompt: StructuredApprovalItem | null
): StructuredPromptResponseTarget | null {
  const token = decodePromptToken(response)
  if (token?.kind === 'approval') {
    return {
      itemId: token.itemId,
      expectedRevision: token.revision,
      optionId: token.optionId
    }
  }
  if (token) {
    return null
  }
  const option = currentPrompt?.body.options.find(
    (candidate) => candidate.id === response || candidate.label === response
  )
  return currentPrompt && option
    ? {
        itemId: currentPrompt.itemId,
        expectedRevision: currentPrompt.revision,
        optionId: option.id
      }
    : null
}
