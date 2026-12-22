// Non-blocking agent questions bridged through the connector prompt slot with byReply + outlivesTurn.
import type { AgentSessionAwaitedQuestion } from '../../shared/agent-session/agent-session-wire'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { ConnectorAnswer } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { structuredAgentSessionAwaitsAnswer } from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { formatAskAnswer } from '../../shared/native-chat/input/questions/native-chat-ask-answer'
import { refusalOf } from './external-conversation-chain'
import { currentChat, type ConversationChat } from './external-conversation-chat'
import type { ExternalConversationHost } from './external-conversation-host'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { refused, type ConversationKey, type Delivery } from './external-conversation-types'
import { connectorWireId } from './external-conversation-wire-id'

const claimedAsync = new WeakMap<ConversationChat, Map<string, string>>()
const optionWireId = (index: number): string => String(index + 1)

export function isAsyncQuestionPrompt(
  prompt: Pick<PendingPrompt, 'kind'> & { outlivesTurn?: true }
): boolean {
  return prompt.kind === 'question' && prompt.outlivesTurn === true
}

function unclaimedSinglePick(
  chat: ConversationChat | null,
  sessionId: string,
  q: AgentSessionAwaitedQuestion | undefined
) {
  const claimed = chat ? claimedAsync.get(chat) : undefined
  if (claimed && claimed.get(sessionId) !== q?.itemId) {
    claimed.delete(sessionId)
  }
  return q?.singlePick && q.options?.length && claimed?.get(sessionId) !== q.itemId
    ? { ...q, options: q.options }
    : null
}

export function pendingAsyncQuestionPrompt(
  chat: ConversationChat | null,
  sessionId: string
): PendingPrompt | null {
  const q = unclaimedSinglePick(
    chat,
    sessionId,
    chat?.readStatusSummary?.(sessionId)?.awaitsQuestion
  )
  return q
    ? {
        kind: 'question',
        promptId: q.itemId,
        question: q.text,
        ...(q.header ? { header: q.header } : {}),
        options: q.options.map(({ label, description }, i) => ({
          id: optionWireId(i),
          label,
          ...(description ? { description } : {})
        })),
        byReply: true,
        outlivesTurn: true
      }
    : null
}

/** Single-chat open async question: in-memory summary first, else one read-only point query at rest. */
export async function readOpenAsyncQuestion(
  chat: ConversationChat | null,
  sessionId: string,
  signal?: AbortSignal
) {
  const live = unclaimedSinglePick(
    chat,
    sessionId,
    chat?.readStatusSummary?.(sessionId)?.awaitsQuestion
  )
  if (live || !chat || signal?.aborted || chat.publishedWork?.(sessionId)) {
    return live
  }
  const conv = chat.deps?.store?.getConversation(sessionId)
  const db = chat.deps?.journalDatabase
  if (!conv || !db || db.isClosed) {
    return null
  }
  const point = await db.readers
    .point(
      { sessionId, operation: { kind: 'status-state', currentFence: conv.currentFence } },
      { signal }
    )
    .catch(() => null)
  const q = point?.kind === 'status-state' ? point.status.summary.openAsyncQuestion : undefined
  return structuredAgentSessionAwaitsAnswer(q, conv.asyncQuestionsSkippedThrough)
    ? unclaimedSinglePick(chat, sessionId, q)
    : null
}

/** Single-conversation open async question lookup for a pre-restart tap (no startup scan). */
export async function openAsyncQuestionForConversation(
  host: ExternalConversationHost,
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  signal: AbortSignal,
  promptId?: string
): Promise<{ itemId: string; text: string; header?: string } | null> {
  const linked = signal.aborted ? null : findLink(store, key)
  const chat = linked && (currentChat(host.chat) ?? (await host.chat?.ensure().catch(() => null)))
  const q = linked && chat ? await readOpenAsyncQuestion(chat, linked.link.sessionId, signal) : null
  if (
    !q ||
    (promptId !== undefined && q.itemId !== promptId && connectorWireId(q.itemId) !== promptId)
  ) {
    return null
  }
  return { itemId: q.itemId, text: q.text, ...(q.header ? { header: q.header } : {}) }
}

export async function answerAsyncQuestion(
  chat: ConversationChat,
  link: ExternalConversationLink,
  answer: { promptId: string; signal: AbortSignal } & ConnectorAnswer,
  taking?: (promptId: string) => void,
  deliverMessage?: (text: string, questionId: string) => Promise<Delivery>
): Promise<Delivery> {
  const q = await readOpenAsyncQuestion(chat, link.sessionId, answer.signal)
  if (!q || (q.itemId !== answer.promptId && connectorWireId(q.itemId) !== answer.promptId)) {
    return refused('prompt_not_pending')
  }
  const index =
    answer.text === undefined
      ? q.options.findIndex((_, i) => optionWireId(i) === answer.optionId)
      : -1
  if (answer.text === undefined && index < 0) {
    return refused('option_not_offered')
  }
  if (!deliverMessage || answer.signal.aborted) {
    return refused(deliverMessage ? refusalOf(answer.signal) : 'agent_not_reachable')
  }
  const text =
    answer.text ??
    formatAskAnswer(
      {
        replyAsMessage: true,
        questions: [{ question: q.text, header: q.header, multiSelect: false, options: q.options }]
      },
      [{ indices: [index] }]
    )
  taking?.(q.itemId)
  const claimed = claimedAsync.get(chat) ?? new Map<string, string>()
  claimedAsync.set(chat, claimed.set(link.sessionId, q.itemId))
  const result = await deliverMessage(text, q.itemId)
  if (result.outcome === 'refused' && claimed.get(link.sessionId) === q.itemId) {
    claimed.delete(link.sessionId)
  }
  return result
}
