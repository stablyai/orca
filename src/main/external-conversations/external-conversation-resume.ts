import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentTurnVerdict } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { NOT_FAILED_REFUSAL } from '#shared/connectors/connector-cloud-contract'
import { DISPATCH_DOUBT_PROVIDER_EXITED } from '../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import type { ConversationChat, ConversationChatHost } from './external-conversation-chat'
import { refused, type Delivery } from './external-conversation-types'
import { turnOpenerOf } from './external-conversation-ended-turn'
import type { LinkedConversation } from './external-conversation-links'
import { conversationHeardTurn } from './external-conversation-restart-cuts'

type ChatJournal = Awaited<ReturnType<ConversationChat['conversation']>>['journal']

/** The newest turn when Orca's own end or its agent's death cut it, or the newest send when its agent
 *  died before opening its turn: the conversation reads each as failed. A person's Stop is a
 *  cancellation, so never this. */
async function cutRequestItemId({ reads }: ChatJournal): Promise<string | null> {
  const orcaCut = await reads.orcaStopCut()
  if (orcaCut) {
    return orcaCut.turnItemId
  }
  const { turn: item } = await reads.restartCut()
  const unopened = await unopenedSendItemId(reads, item?.sequence ?? 0)
  if (unopened) {
    return unopened
  }
  const turn = readAgentJournalTurn(item?.body)
  const cut =
    turn && agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })
  return item && cut === 'interruption' ? item.itemId : null
}

/** The chat's newest send, made after its newest turn, when the agent exited without answering it. */
async function unopenedSendItemId(
  reads: ChatJournal['reads'],
  newestTurnAt: number
): Promise<string | null> {
  const { ids } = await reads.input({ kind: 'recovered-unknown-ids' })
  const newest = ids.at(-1)
  const send = newest === undefined ? undefined : await reads.submission(newest)
  const sentAt = send?.acceptedSequence
  if (send?.reason !== DISPATCH_DOUBT_PROVIDER_EXITED || !sentAt || sentAt < newestTurnAt) {
    return null
  }
  const cleared = (await reads.contextFloor())?.sequence ?? 0
  const { answer: sentAfter } = await reads.input({ kind: 'sent-after', sequence: sentAt })
  return sentAfter || cleared > sentAt ? null : agentJournalSubmissionKey(send.clientMessageId)
}

/** Idle with its newest turn failed and not resumed: what a thread's Resume continues. As a person's
 *  message the continue lifts the queue's pause, so what waited there runs after it. An unreadable
 *  chat is taken as not. `conversation`: the thread pressing it, which only continues a
 *  cut request it heard (a shared chat's turn begun in Orca is not its to continue). */
async function chatAwaitsResume(
  chat: ConversationChat | null,
  sessionId: string,
  conversation?: LinkedConversation
): Promise<boolean> {
  if (!chat) {
    return false
  }
  try {
    // Live work, not the published view: a send admitted a moment ago already holds the chat.
    const busy = async () => {
      const work = await chat.currentWork(sessionId)
      return Boolean(work && (work.working() || work.hasActionablePrompt()))
    }
    if (await busy()) {
      return false
    }
    const { journal } = await chat.conversation(sessionId)
    // Any failed pause, including one that lets other agents' mail run past it (#47220).
    const pauses = await journal.queuedMessages.pauses()
    if (pauses.some((pause) => pause.reason === 'failed')) {
      return true
    }
    const cut = await cutRequestItemId(journal)
    if (!cut || !conversation) {
      return cut !== null
    }
    // A send no turn took is its own opener.
    const opener = (await turnOpenerOf(chat, sessionId, cut)) ?? (await journal.reads.item(cut))
    if (!conversationHeardTurn(conversation, opener)) {
      return false
    }
    // A send admitted during that read moved the chat on.
    return !(await busy()) && (await cutRequestItemId(journal)) === cut
  } catch {
    return false
  }
}

/** A resume to a chat resumed, answered or replaced since its press: refused, never run twice. The
 *  chat host is installed first, as a delivery does, so one not yet opened since a restart counts. */
export async function resumeRefusal(
  message: { resume?: true },
  chats: ConversationChatHost | undefined,
  sessionId: string,
  conversation?: LinkedConversation
): Promise<Delivery | null> {
  if (!message.resume) {
    return null
  }
  const chat = (await chats?.ensure()) ?? null
  if (!chat) {
    return refused('agent_not_reachable')
  }
  return (await chatAwaitsResume(chat, sessionId, conversation))
    ? null
    : refused(NOT_FAILED_REFUSAL)
}
