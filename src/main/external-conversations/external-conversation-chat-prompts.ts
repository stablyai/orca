// A linked chat's pending approval or question as the connector shows it, and an answer pressed there.
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type {
  AgentJournalQuestion,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  CONNECTOR_PROMPT_LIMITS,
  type ConnectorAnswer
} from '../../shared/connectors/connector-cloud-contract'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionPromptQuestions } from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { approvalJournalOwnOption } from '../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { formatConnectorApprovalSummary } from './external-conversation-approval-summary'
import {
  answerAsyncQuestion,
  isAsyncQuestionPrompt,
  pendingAsyncQuestionPrompt,
  restoredAsyncQuestion
} from './external-conversation-async-questions'
export { isAsyncQuestionPrompt }
import { refusalOf } from './external-conversation-chain'
import {
  callerFor,
  envelope,
  type ConversationChat,
  type ConversationChatHost,
  currentChat,
  liveLinkAgent
} from './external-conversation-chat'
import { refused, type Delivery } from './external-conversation-types'
import { fitOptionMeanings, optionMeanings } from './external-conversation-option-meanings'
import { connectorWireId } from './external-conversation-wire-id'

/** The first pending prompt as of the chat's last status publish. */
function pendingItem(
  chat: ConversationChat | null,
  link: ExternalConversationLink
): AgentJournalRenderItem | null {
  return chat?.publishedWork(link.sessionId)?.actionablePrompts[0] ?? null
}

/** One question picked from its options, as buttons can ask it; free text and multi-select stay in Orca. */
function buttonQuestion(item: AgentJournalRenderItem): AgentJournalQuestion | null {
  if (item.body.kind !== 'question') {
    return null
  }
  const questions = agentSessionPromptQuestions(item.body)
  const [question] = questions
  return questions.length === 1 && question && !question.multiSelect && question.options.length > 0
    ? question
    : null
}

function replyQuestion(item: AgentJournalRenderItem): AgentJournalQuestion | null {
  if (item.body.kind !== 'question') {
    return null
  }
  const questions = agentSessionPromptQuestions(item.body)
  const [question] = questions
  return questions.length === 1 && question?.freeTextQuestionId && question.options.length === 0
    ? question
    : null
}

/** One pick-several question whose whole list fits a card, answered with the listed numbers. */
function numbersQuestion(item: AgentJournalRenderItem): AgentJournalQuestion | null {
  const questions = item.body.kind === 'question' ? agentSessionPromptQuestions(item.body) : []
  const [question] = questions
  return questions.length === 1 &&
    question?.multiSelect &&
    question.options.length > 0 &&
    Buffer.byteLength(wholeText(questions, true)) <= CONNECTOR_PROMPT_LIMITS.maxTextBytes
    ? question
    : null
}

/** "1, 3" as those options; any other words are the person's own, where the agent takes them. */
function numbersAnswer(question: AgentJournalQuestion, text: string) {
  // NFKC: Chinese and Japanese keyboards type full-width digits and commas.
  const numbers = text
    .normalize('NFKC')
    .split(/[\s,\u3001]+/u)
    .filter(Boolean)
  if (numbers.every((number) => /^\d+$/.test(number))) {
    const picked = numbers.flatMap((number) => question.options[Number(number) - 1] ?? [])
    return picked.length > 0 && picked.length === numbers.length
      ? { questionId: question.id, optionIds: [...new Set(picked.map(({ id }) => id))] }
      : null
  }
  return question.freeTextQuestionId
    ? { questionId: question.id, optionIds: [], other: text }
    : null
}

function wholeText(questions: readonly AgentJournalQuestion[], numbered: boolean): string {
  return fitOptionMeanings((room) =>
    questions
      .map((question, index) => {
        const meanings = optionMeanings(question.options, room, numbered)
        return [
          question.header,
          `${questions.length > 1 ? `${index + 1}. ` : ''}${question.question}`,
          ...(meanings.length > 0 ? meanings : question.options.map((option) => option.label))
        ]
          .filter(Boolean)
          .join('\n')
      })
      .join('\n\n')
  )
}

function questionText(item: AgentJournalRenderItem, numbered: boolean): string | undefined {
  if (item.body.kind !== 'question') {
    return undefined
  }
  const text = wholeText(agentSessionPromptQuestions(item.body), numbered)
  let result = ''
  let bytes = 0
  for (const char of text) {
    bytes += Buffer.byteLength(char)
    if (bytes > CONNECTOR_PROMPT_LIMITS.maxTextBytes) {
      break
    }
    result += char
  }
  return result || undefined
}

// Orca words these agents' approval options itself; any other agent words its own, even as "Allow".
const ORCA_WORDED_AGENTS = new Set(['claude', 'codex', 'pi'])

// Options travel by position: a journal option id can be longer than the wire's ids allow.
const optionWireId = (index: number): string => String(index + 1)

/** Approvals and one-pick questions are answerable here; anything else only Orca's chat view can answer. */
export function pendingChatPrompt(
  chat: ConversationChat | null,
  link: ExternalConversationLink
): PendingPrompt | null {
  const item = pendingItem(chat, link)
  if (!item) {
    return pendingAsyncQuestionPrompt(chat, link.sessionId)
  }
  const { body } = item
  const promptId = item.itemId
  const question = buttonQuestion(item)
  if (question) {
    return {
      kind: 'question',
      promptId,
      // Buttons show only labels. GitHub's comment lists the meanings itself.
      question:
        link.source === 'github'
          ? question.question
          : fitOptionMeanings((room) =>
              [question.question, optionMeanings(question.options, room).join('\n')]
                .filter(Boolean)
                .join('\n\n')
            ),
      ...(question.header ? { header: question.header } : {}),
      options: question.options.map(({ label, description }, index) => ({
        id: optionWireId(index),
        label,
        ...(description ? { description } : {})
      }))
    }
  }
  const tool = body.kind === 'approval' ? body.displayName || body.title : ''
  if (body.kind !== 'approval' || !tool) {
    // Slack and Discord take the reply in the cloud, which is not told of numbers.
    const local = link.source === 'telegram' || link.source === 'lark'
    const byNumber = local && numbersQuestion(item) !== null
    const text = questionText(item, byNumber)
    // A question without words can't tell the chat that a message answers it.
    const byReply = byNumber || (replyQuestion(item) && (text?.trim() || !local))
    return {
      kind: 'unsupported',
      promptId,
      ...(link.bot
        ? {
            text,
            ...(byReply ? { byReply: true as const } : {}),
            ...(byNumber ? { byNumber: true as const } : {})
          }
        : {})
    }
  }
  const agent = liveLinkAgent(
    (sessionId) => chat?.deps?.store?.getConversation(sessionId)?.provider,
    link
  )
  const summary = formatConnectorApprovalSummary(body, tool, {
    markdown: link.source !== 'telegram' && link.source !== 'imessage'
  })
  return {
    kind: 'approval',
    promptId,
    tool,
    ...(summary ? { summary } : {}),
    options: body.options.map((option) => {
      const { id, label, description } = option
      const own = ORCA_WORDED_AGENTS.has(agent) ? approvalJournalOwnOption(option) : undefined
      return { id, label, ...(description ? { description } : {}), ...(own ? { own } : {}) }
    })
  }
}

/** The host fields of an answer, as a click in Orca would send them; null when not offered. */
function answerFields(item: AgentJournalRenderItem, answer: ConnectorAnswer) {
  const target = { itemId: item.itemId, expectedRevision: item.revision }
  if (answer.text !== undefined) {
    const listed = numbersQuestion(item)
    const question = replyQuestion(item)
    const typed = listed
      ? numbersAnswer(listed, answer.text)
      : question && { questionId: question.id, optionIds: [], other: answer.text }
    return typed ? { kind: 'question' as const, fields: { ...target, answers: [typed] } } : null
  }
  const { optionId } = answer
  if (item.body.kind === 'approval') {
    const option = item.body.options.find(
      ({ id }) => id === optionId || connectorWireId(id) === optionId
    )
    return option ? { kind: 'approval' as const, fields: { ...target, optionId: option.id } } : null
  }
  const question = buttonQuestion(item)
  const option = question?.options.find((_, index) => optionWireId(index) === optionId)
  return question && option
    ? {
        kind: 'question' as const,
        fields: { ...target, answers: [{ questionId: question.id, optionIds: [option.id] }] }
      }
    : null
}

/** An answer to the prompt the connector names by its own id or its cloud wire id; `taking` gets
 *  the prompt's own id before the agent hears the answer. */
export async function answerChatPrompt(
  chat: ConversationChat | null,
  link: ExternalConversationLink,
  answer: { promptId: string; signal: AbortSignal } & ConnectorAnswer,
  taking?: (promptId: string) => void,
  deliverMessage?: (text: string, questionId: string) => Promise<Delivery>
): Promise<Delivery> {
  const work = await chat?.currentWork(link.sessionId)
  const item = work
    ?.actionablePrompts()
    .find(({ itemId }) => itemId === answer.promptId || connectorWireId(itemId) === answer.promptId)
  if (!chat) {
    return refused('prompt_not_pending')
  }
  if (!item) {
    return answerAsyncQuestion(chat, link, answer, taking, deliverMessage)
  }
  taking?.(item.itemId)
  if (answer.text === undefined && item.body.kind !== 'approval' && !buttonQuestion(item)) {
    return refused('prompt_unsupported')
  }
  const answering = answerFields(item, answer)
  if (!answering) {
    return refused('option_not_offered')
  }
  const { kind, fields } = answering
  const mutation = envelope(chat, link, `agentSession.respondTo:${kind}`, fields)
  if (!mutation || answer.signal.aborted) {
    return refused(mutation ? refusalOf(answer.signal) : 'agent_not_reachable')
  }
  try {
    const result = await chat.mutations.respondToPrompt(callerFor(link), {
      ...fields,
      kind,
      envelope: mutation
    })
    if (result.ok) {
      return { outcome: 'accepted' }
    }
    const { code } = result.refusal
    return refused(
      code === 'agent_session_item_revision_stale' || code === 'agent_session_already_resolved'
        ? 'prompt_not_pending'
        : 'agent_not_reachable'
    )
  } catch {
    return { outcome: 'unknown', reason: 'writer_failed' }
  }
}

export function chatPromptFacts(chats: ConversationChatHost | undefined) {
  return {
    pendingPrompt: (link: ExternalConversationLink) => pendingChatPrompt(currentChat(chats), link),
    pendingPrompts: (sessionId: string) =>
      currentChat(chats)?.publishedWork(sessionId)?.actionablePrompts ?? [],
    openAsyncQuestionId: (sessionId: string) =>
      currentChat(chats)?.readStatusSummary?.(sessionId)?.awaitsQuestion?.itemId ??
      restoredAsyncQuestion(currentChat(chats), sessionId)?.itemId ??
      null,
    turnOpener: (sessionId: string) =>
      currentChat(chats)?.publishedWork(sessionId)?.activeTurnOpener ?? null,
    asyncQuestionOpener: (sessionId: string) =>
      currentChat(chats)?.publishedWork(sessionId)?.asyncQuestionOpener ?? null,
    turnStartedAt: (sessionId: string) => {
      const item = currentChat(chats)?.publishedWork(sessionId)?.activeTurn?.item
      return item ? (readAgentJournalTurn(item.body)?.startedAt ?? item.observedAt) : null
    },
    turnCommand: (sessionId: string) => currentChat(chats)?.publishedWork(sessionId)?.toolCommand,
    planWrite: (sessionId: string) => currentChat(chats)?.publishedWork(sessionId)?.planWrite,
    turnPlan: async (sessionId: string) => {
      const reads = await currentChat(chats)?.journalReads(sessionId)
      return (await reads?.latestTaskList()) ?? null
    },
    resolvedPrompt: async (sessionId: string, itemId: string) => {
      const reads = await currentChat(chats)?.journalReads(sessionId)
      return (await reads?.item(itemId)) ?? null
    }
  }
}
