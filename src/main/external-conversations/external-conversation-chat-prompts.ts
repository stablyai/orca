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
import {
  promptRefusal,
  questionCard,
  linkedClarification,
  selectedOptionIds,
  skipClarification,
  SKIP_CLARIFY
} from './external-conversation-clarification'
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

function questionText(item: AgentJournalRenderItem): string | undefined {
  if (item.body.kind !== 'question') {
    return undefined
  }
  const questions = agentSessionPromptQuestions(item.body)
  const text = questions
    .map((question, index) =>
      [
        question.header,
        `${questions.length > 1 ? `${index + 1}. ` : ''}${question.question}`,
        ...question.options.map((option) => option.label)
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n')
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

/** Show the choices and reply mode the linked chat can actually deliver. */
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
  const clarify = chat && linkedClarification(chat, link, item)
  const question = clarify ?? buttonQuestion(item)
  if (question) {
    return questionCard(promptId, question, !!clarify)
  }
  const tool = body.kind === 'approval' ? body.displayName || body.title : ''
  if (body.kind !== 'approval' || !tool) {
    return {
      kind: 'unsupported',
      promptId,
      ...(link.bot
        ? { text: questionText(item), ...(replyQuestion(item) ? { byReply: true as const } : {}) }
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
function answerFields(
  item: AgentJournalRenderItem,
  answer: ConnectorAnswer,
  clarify: AgentJournalQuestion | null
) {
  const target = { itemId: item.itemId, expectedRevision: item.revision }
  if (answer.text !== undefined) {
    if (clarify?.multiSelect) {
      const optionIds = selectedOptionIds(clarify, answer.text)
      return optionIds
        ? {
            kind: 'question' as const,
            fields: { ...target, answers: [{ questionId: clarify.id, optionIds }] }
          }
        : null
    }
    const question = replyQuestion(item)
    return question
      ? {
          kind: 'question' as const,
          fields: {
            ...target,
            answers: [{ questionId: question.id, optionIds: [], other: answer.text }]
          }
        }
      : null
  }
  const { optionId } = answer
  if (item.body.kind === 'approval') {
    const option = item.body.options.find(
      ({ id }) => id === optionId || connectorWireId(id) === optionId
    )
    return option ? { kind: 'approval' as const, fields: { ...target, optionId: option.id } } : null
  }
  const question = buttonQuestion(item)
  const option = question?.options.find((_, index) => String(index + 1) === optionId)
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
  answer: { promptId: string; signal: AbortSignal; isStale?: () => boolean } & ConnectorAnswer,
  taking?: (promptId: string) => void,
  deliverMessage?: (text: string, questionId: string) => Promise<Delivery>
): Promise<Delivery> {
  const work = await chat?.currentWork(link.sessionId)
  // The installation can be detached while currentWork reads the journal.
  if (answer.isStale?.()) {
    return refused('connectors_disabled')
  }
  const item = work
    ?.actionablePrompts()
    .find(({ itemId }) => itemId === answer.promptId || connectorWireId(itemId) === answer.promptId)
  if (!chat) {
    return refused('prompt_not_pending')
  }
  if (!item) {
    return answerAsyncQuestion(chat, link, answer, taking, deliverMessage)
  }
  const clarify = linkedClarification(chat, link, item)
  if (clarify && answer.optionId === SKIP_CLARIFY) {
    taking?.(item.itemId)
    return skipClarification(chat, link, item, answer.signal)
  }
  if (answer.text === undefined && item.body.kind !== 'approval' && !buttonQuestion(item)) {
    return refused('prompt_unsupported')
  }
  const answering = answerFields(item, answer, clarify)
  if (!answering) {
    return refused('option_not_offered')
  }
  taking?.(item.itemId)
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
    return promptRefusal(result.refusal.code)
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
