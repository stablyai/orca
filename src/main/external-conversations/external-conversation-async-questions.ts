// Non-blocking agent questions bridged through the connector prompt slot with byReply + outlivesTurn.
import type { AgentSessionAwaitedQuestion } from '../../shared/agent-session/agent-session-awaited-wire'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { ConnectorAnswer } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { structuredAgentSessionAwaitsAnswer } from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { formatAskAnswer } from '../../shared/native-chat/input/questions/native-chat-ask-answer'
import { refusalOf } from './external-conversation-chain'
import type { ConversationChat } from './external-conversation-chat'
import { refused, type Delivery } from './external-conversation-types'
import { connectorWireId } from './external-conversation-wire-id'

const claimedAsync = new WeakMap<ConversationChat, Map<string, string>>()
const optionWireId = (index: number): string => String(index + 1)

export function isAsyncQuestionPrompt(
  prompt: Pick<PendingPrompt, 'kind'> & { outlivesTurn?: true }
): boolean {
  return prompt.kind === 'question' && prompt.outlivesTurn === true
}

function openAsyncQuestion(chat: ConversationChat | null, sessionId: string) {
  const q = chat?.readStatusSummary?.(sessionId)?.awaitsQuestion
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
  const q = openAsyncQuestion(chat, sessionId)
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

/** Opens an at-rest linked chat only when its journal still holds an open single-pick question. */
export async function hydrateOpenAsyncQuestion(
  chat: ConversationChat,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (
    signal?.aborted ||
    chat.publishedWork?.(sessionId) ||
    openAsyncQuestion(chat, sessionId) ||
    !chat.conversation
  ) {
    return false
  }
  const conv = chat.deps?.store?.getConversation(sessionId)
  if (!conv) {
    return false
  }
  const db = chat.deps?.journalDatabase
  let status: { summary: { openAsyncQuestion?: AgentSessionAwaitedQuestion } } | null = null
  if (db && !db.isClosed) {
    const point = await db.readers
      .point(
        { sessionId, operation: { kind: 'status-state', currentFence: conv.currentFence } },
        { signal }
      )
      .catch(() => null)
    status = point?.kind === 'status-state' ? point.status : null
  } else if (chat.journalReads) {
    const reads = await chat.journalReads(sessionId).catch(() => null)
    status = reads ? await reads.statusState(conv.currentFence).catch(() => null) : null
  }
  if (signal?.aborted || !status) {
    return false
  }
  const q = status.summary.openAsyncQuestion
  if (
    !structuredAgentSessionAwaitsAnswer(q, conv.asyncQuestionsSkippedThrough) ||
    !q?.singlePick ||
    !q.options?.length
  ) {
    return false
  }
  await chat.conversation(sessionId).catch(() => null)
  if (!signal?.aborted) {
    await chat.hydrateStatus?.(sessionId).catch(() => undefined)
  }
  return Boolean(openAsyncQuestion(chat, sessionId))
}

export async function answerAsyncQuestion(
  chat: ConversationChat,
  link: ExternalConversationLink,
  answer: { promptId: string; signal: AbortSignal } & ConnectorAnswer,
  taking?: (promptId: string) => void,
  deliverMessage?: (text: string, questionId: string) => Promise<Delivery>
): Promise<Delivery> {
  if (!openAsyncQuestion(chat, link.sessionId) && !chat.publishedWork?.(link.sessionId)) {
    await hydrateOpenAsyncQuestion(chat, link.sessionId, answer.signal)
  }
  const q = openAsyncQuestion(chat, link.sessionId)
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
