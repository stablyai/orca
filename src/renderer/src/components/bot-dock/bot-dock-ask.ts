// What a waiting bot asks, as the dock draws it: one question's choices or an approval's options.
// One click answers it only when the dock shows all the chat's own card would and a choice needs no
// more than that click; anything else shows its text and opens Orca.
import type { BotDockAsk } from '../../../../shared/bots/bot-dock-snapshot'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse,
  AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { approvalDetailPreview } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { boundJournalKeyComponent } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'

const MAX_OPTIONS = 6
const TEXT_MAX = 500
const DETAIL_MAX = 300
const LABEL_MAX = 120
const DESCRIPTION_MAX = 200

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text
}

/** A choice the dock shows in full (two cut labels could read the same and answer differently),
 *  with no preview block to compare, which only the chat's card draws. */
function choiceFits(option: AgentJournalPromptOption): boolean {
  return (
    // An id the dock's answer contract can't carry (ACP allows an empty one) would make the whole
    // ask fail admission; such an ask falls back to Open in Orca instead.
    option.id.length > 0 &&
    option.id.length <= AGENT_SESSION_RESPONSE_OPTION_ID_MAX_LENGTH &&
    option.label.length <= LABEL_MAX &&
    (!option.description || option.description.length <= DESCRIPTION_MAX) &&
    !option.preview
  )
}

function choices(options: readonly AgentJournalPromptOption[]): BotDockAsk['options'] {
  return options.map((option) => ({
    id: option.id,
    label: option.label,
    description: option.description ?? null
  }))
}

/** The chat's card shows or does more than the dock can: a page to open, a plan, write access, a
 *  reason, a blocked path, or an answer only a person may give in full; or its detail is cut. */
function approvalNeedsCard(body: AgentJournalApprovalItem): boolean {
  return Boolean(
    body.subject ||
    body.description ||
    body.decisionReason ||
    body.blockedPath ||
    body.personOnly ||
    (body.detail &&
      (approvalDetailPreview(body.detail) !== body.detail || body.detail.length > DETAIL_MAX))
  )
}

export function botDockAsk(sessionId: string, prompt: StructuredPromptItem): BotDockAsk {
  // A Codex item id can carry a long encoded question id; past the bound it becomes a digest.
  const id = boundJournalKeyComponent(`${sessionId}|${prompt.itemId}|${prompt.revision}`)
  const { body } = prompt
  if (body.kind === 'approval') {
    const text = body.displayName ?? body.title
    const oneClick =
      body.options.length > 0 &&
      body.options.length <= MAX_OPTIONS &&
      body.options.every(choiceFits) &&
      text.length <= TEXT_MAX &&
      !approvalNeedsCard(body)
    return {
      id,
      kind: 'approval',
      text: clip(text, TEXT_MAX),
      detail: body.detail ? clip(approvalDetailPreview(body.detail), DETAIL_MAX) : null,
      options: oneClick ? choices(body.options) : [],
      oneClick
    }
  }
  const questions = agentSessionPromptQuestions(body)
  const first = questions[0]
  const text = first?.question || body.question
  const oneClick =
    questions.length === 1 &&
    first !== undefined &&
    !first.multiSelect &&
    first.options.length > 0 &&
    first.options.length <= MAX_OPTIONS &&
    first.options.every(choiceFits) &&
    text.length <= TEXT_MAX
  return {
    id,
    kind: 'question',
    text: clip(text, TEXT_MAX),
    detail: null,
    options: oneClick ? choices(first.options) : [],
    oneClick
  }
}

/** The answer one choice in the dock gives: the approval's option, or that one question's pick;
 *  null for an ask the dock offers only Open in Orca for. */
export function botDockAskResponse(
  prompt: StructuredPromptItem,
  optionId: string
): AgentSessionPromptResponse | null {
  const ask = botDockAsk('', prompt)
  if (!ask.oneClick || !ask.options.some((option) => option.id === optionId)) {
    return null
  }
  const { body } = prompt
  if (body.kind === 'approval') {
    return { kind: 'option', optionId }
  }
  const [question] = agentSessionPromptQuestions(body)
  return question
    ? { kind: 'answers', answers: [{ questionId: question.id, optionIds: [optionId] }] }
    : null
}
