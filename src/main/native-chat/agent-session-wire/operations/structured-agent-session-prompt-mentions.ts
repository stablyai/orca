import { botMentionTokens } from '#shared/bots/turns/bot-mention-context'
import {
  AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES,
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse,
  type AgentSessionQuestionAnswer
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

/** Append `<orca_context>` for bots named in free-text question answers before provider delivery,
 *  leaving the journaled answers clean and skipping schema-typed form fields. */
export async function withQuestionBotMentions(
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'turnContext'>,
  prompt: AgentJournalApprovalItem | AgentJournalQuestionItem,
  choice: {
    response: AgentSessionPromptResponse
    answers?: AgentSessionQuestionAnswer[]
  }
): Promise<AgentSessionPromptResponse> {
  const resolveMentions = ctx.turnContext?.mentions
  if (prompt.kind !== 'question' || choice.response.kind !== 'answers' || !resolveMentions) {
    return choice.response
  }
  const questionsById = new Map(
    agentSessionPromptQuestions(prompt).map((question) => [question.id, question])
  )
  const rawById = new Map(
    (choice.answers ?? choice.response.answers).map((answer) => [answer.questionId, answer.other])
  )
  let changed = false
  const answers = await Promise.all(
    choice.response.answers.map(async (answer) => {
      const rawOther = rawById.get(answer.questionId)
      if (
        !answer.other ||
        !rawOther ||
        questionsById.get(answer.questionId)?.freeTextInput?.typedValue ||
        botMentionTokens(rawOther).length === 0
      ) {
        return answer
      }
      const mentionContext = await resolveMentions(ctx.sessionId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: rawOther }]
      }).catch(() => null)
      if (!mentionContext) {
        return answer
      }
      const enriched = `${answer.other}\n\n${mentionContext}`
      if (Buffer.byteLength(enriched, 'utf8') > AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES) {
        return answer
      }
      changed = true
      return { ...answer, other: enriched }
    })
  )
  return changed ? { kind: 'answers', answers } : choice.response
}
