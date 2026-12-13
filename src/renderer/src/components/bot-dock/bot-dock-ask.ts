// What a waiting bot asks, as the dock draws it: one question's choices or an approval's options.
// Anything one click can't answer (several questions, several picks) shows its text and opens Orca.
import type { BotDockAsk } from '../../../../shared/bots/bot-dock-snapshot'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { approvalDetailPreview } from '../../../../shared/agent-session/requests/prompts/agent-session-approval-detail-preview'
import { boundJournalKeyComponent } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'

const MAX_OPTIONS = 6

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text
}

export function botDockAsk(sessionId: string, prompt: StructuredPromptItem): BotDockAsk {
  // A Codex item id can carry a long encoded question id; past the bound it becomes a digest.
  const id = boundJournalKeyComponent(`${sessionId}|${prompt.itemId}|${prompt.revision}`)
  const { body } = prompt
  if (body.kind === 'approval') {
    const options = body.options.slice(0, MAX_OPTIONS)
    return {
      id,
      kind: 'approval',
      text: clip(body.displayName ?? body.title, 500),
      detail: body.detail ? clip(approvalDetailPreview(body.detail), 300) : null,
      options: options.map((option) => ({
        id: option.id,
        label: clip(option.label, 120),
        description: option.description ? clip(option.description, 200) : null
      })),
      oneClick: options.length > 0
    }
  }
  const questions = agentSessionPromptQuestions(body)
  const first = questions[0]
  const oneClick =
    questions.length === 1 &&
    first !== undefined &&
    !first.multiSelect &&
    first.options.length > 0 &&
    first.options.length <= MAX_OPTIONS
  return {
    id,
    kind: 'question',
    text: clip(first?.question || body.question, 500),
    detail: null,
    options: oneClick
      ? first.options.map((option) => ({
          id: option.id,
          label: clip(option.label, 120),
          description: option.description ? clip(option.description, 200) : null
        }))
      : [],
    oneClick
  }
}

/** The answer one choice in the dock gives: the approval's option, or that one question's pick. */
export function botDockAskResponse(
  prompt: StructuredPromptItem,
  optionId: string
): AgentSessionPromptResponse | null {
  const { body } = prompt
  if (body.kind === 'approval') {
    return body.options.some((option) => option.id === optionId)
      ? { kind: 'option', optionId }
      : null
  }
  const [question, ...rest] = agentSessionPromptQuestions(body)
  if (!question || rest.length > 0 || !question.options.some((option) => option.id === optionId)) {
    return null
  }
  return { kind: 'answers', answers: [{ questionId: question.id, optionIds: [optionId] }] }
}
