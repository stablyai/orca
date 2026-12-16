// Non-blocking agent questions bridged through the connector prompt slot with byReply + outlivesTurn.
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type {
  ConnectorAnswer,
  ConnectorPrompt
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { formatAskAnswer } from '../../shared/native-chat/input/questions/native-chat-ask-answer'
import { refusalOf } from './external-conversation-chain'
import type { ConversationChat } from './external-conversation-chat'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane, refused, type Delivery } from './external-conversation-types'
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

export async function answerAsyncQuestion(
  chat: ConversationChat,
  link: ExternalConversationLink,
  answer: { promptId: string; signal: AbortSignal } & ConnectorAnswer,
  taking?: (promptId: string) => void,
  deliverMessage?: (text: string) => Promise<Delivery>
): Promise<Delivery> {
  const q = openAsyncQuestion(chat, link.sessionId)
  if (!q || (q.itemId !== answer.promptId && connectorWireId(q.itemId) !== answer.promptId)) {
    return refused('prompt_not_pending')
  }
  const index =
    answer.text === undefined
      ? q.options.findIndex(
          (_, i) =>
            optionWireId(i) === answer.optionId ||
            connectorWireId(optionWireId(i)) === answer.optionId
        )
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
  const result = await deliverMessage(text)
  if (result.outcome === 'refused' && claimed.get(link.sessionId) === q.itemId) {
    claimed.delete(link.sessionId)
  }
  return result
}

/** Tracks async question cards shown per pane in the current turn and re-emits open ones. */
export class ShownAsyncQuestions {
  private readonly ids = new Map<string, Set<string>>()

  note(paneKey: string, prompt: ConnectorPrompt): void {
    if (isAsyncQuestionPrompt(prompt)) {
      const set = this.ids.get(paneKey) ?? new Set<string>()
      this.ids.set(paneKey, set.add(prompt.promptId))
    }
  }

  forget(paneKey: string): void {
    this.ids.delete(paneKey)
  }

  clear(): void {
    this.ids.clear()
  }

  shownFor(
    paneKey: string,
    linked: LinkedConversation | null,
    read: (linked: LinkedConversation) => ConnectorPrompt | null
  ): ReadonlySet<string> {
    const out = new Set(this.ids.get(paneKey))
    const current = linked ? read(linked) : null
    if (current && isAsyncQuestionPrompt(current)) {
      out.add(current.promptId)
    }
    return out
  }

  sync(
    linked: LinkedConversation | null,
    read: (linked: LinkedConversation) => ConnectorPrompt | null,
    alreadyShown: (promptId: string) => boolean,
    emit: (event: ConversationEvent) => void,
    force = false
  ): void {
    const prompt = linked ? read(linked) : null
    if (
      linked &&
      prompt &&
      isAsyncQuestionPrompt(prompt) &&
      (force || !alreadyShown(prompt.promptId))
    ) {
      emit({
        kind: 'prompt',
        ...conversationPane(linked.link, linked.workspace.worktreeId),
        prompt
      })
    }
  }
}
