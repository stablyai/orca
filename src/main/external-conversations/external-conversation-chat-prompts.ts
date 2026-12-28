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
import {
  AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES,
  agentSessionPromptQuestions
} from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { approvalJournalOwnOption } from '../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { parseAskFromToolInput } from '#shared/native-chat/input/native-chat-ask'
import { askAnswerQuote } from '#shared/native-chat/input/questions/native-chat-ask-answer'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { redactPostStrings } from '#shared/connectors/connector-post-redaction'
import { cutPromptText } from './cut-prompt-text'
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

// Their typed answers are read on this host; other apps' in the cloud.
const typesHere = ({ source }: ExternalConversationLink): boolean =>
  source === 'telegram' || source === 'lark'

/** One question answered with typed words, exactly as typed: "1, 3" is the agent's to understand. */
function replyQuestion(
  item: AgentJournalRenderItem,
  link: ExternalConversationLink
): AgentJournalQuestion | null {
  if (item.body.kind !== 'question') {
    return null
  }
  const questions = agentSessionPromptQuestions(item.body)
  const [question] = questions
  return questions.length === 1 &&
    question?.freeTextQuestionId &&
    (question.options.length === 0 || (question.multiSelect && typesHere(link)))
    ? question
    : null
}

function questionText(item: AgentJournalRenderItem, numbered: boolean): string {
  if (item.body.kind !== 'question') {
    return ''
  }
  const questions = agentSessionPromptQuestions(item.body)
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

// Orca words these agents' approval options itself; any other agent words its own, even as "Allow".
const ORCA_WORDED_AGENTS = new Set(['claude', 'codex', 'pi'])

// Options travel by position: a journal option id can be longer than the wire's ids allow.
const optionWireId = (index: number): string => String(index + 1)

/** Approvals and one-pick questions are answerable here; anything else only Orca's chat view can answer. */
export function pendingChatPrompt(
  chat: ConversationChat | null,
  link: ExternalConversationLink
): PendingPrompt | null {
  // Before any of its text is cut; an answer is read from the item itself.
  const item = redactPostStrings(pendingItem(chat, link))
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
    const typed = replyQuestion(item, link) !== null
    const whole = questionText(item, typed)
    const text = cutPromptText(whole, CONNECTOR_PROMPT_LIMITS.maxTextBytes)
    // Shown without words or cut off, it can't tell the chat what a message would answer.
    const byReply = typed && (!typesHere(link) || (text.trim() !== '' && text === whole))
    return {
      kind: 'unsupported',
      promptId,
      ...(link.bot
        ? { text: text || undefined, ...(byReply ? { byReply: true as const } : {}) }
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
  link: ExternalConversationLink,
  answer: ConnectorAnswer
) {
  const target = { itemId: item.itemId, expectedRevision: item.revision }
  if (answer.text !== undefined) {
    const question = replyQuestion(item, link)
    return question && Buffer.byteLength(answer.text) <= AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES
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
  const answering = answerFields(item, link, answer)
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
    answeredByCard: async (sessionId: string, promptId: string) => {
      const reads = await currentChat(chats)?.journalReads(sessionId)
      if (!reads) {
        throw new Error('chat journal unavailable')
      }
      const [asked, newest] = await Promise.all([reads.item(promptId), reads.promptItem('last')])
      // An answer to the same question asked earlier isn't this one's.
      if (
        asked?.body.kind !== 'message' ||
        newest?.body.kind !== 'message' ||
        newest.sequence < asked.sequence
      ) {
        return false
      }
      // Orca's card may quote a trimmed copy of the question.
      const flat = (text: string) => text.replaceAll(/\s+/g, ' ').trim()
      const words = flat(messageWords(newest.body))
      return asked.body.blocks.some(
        (block) =>
          block.type === 'tool-call' &&
          parseAskFromToolInput(block.name, block.input)?.questions.some((question) =>
            words.includes(flat(askAnswerQuote(question)))
          )
      )
    },
    resolvedPrompt: async (sessionId: string, itemId: string) => {
      const reads = await currentChat(chats)?.journalReads(sessionId)
      return (await reads?.item(itemId)) ?? null
    }
  }
}
