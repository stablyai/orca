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

type JournalReads = Awaited<ReturnType<ConversationChat['conversation']>>['journal']['reads']

/** The newest request, when Orca's own end or its agent's death cut it: its open turn, or the message
 *  when no turn opened. None once anything newer was asked, however that ended. */
async function cutRequestItemId(reads: JournalReads): Promise<string | null> {
  const orcaCut = await reads.orcaStopCut()
  if (orcaCut) {
    return orcaCut.turnItemId
  }
  const { turn: item, movedOn } = await reads.restartCut()
  if (!item || movedOn) {
    return lostSendItemId(reads)
  }
  const turn = readAgentJournalTurn(item.body)
  const verdict =
    turn && agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })
  return verdict === 'interruption' ? item.itemId : null
}

/** The newest message, when its agent exited before opening a turn for it. */
async function lostSendItemId(reads: JournalReads): Promise<string | null> {
  const { ids } = await reads.input({ kind: 'recovered-unknown-ids' })
  const newest = ids.at(-1)
  const send = newest === undefined ? undefined : await reads.submission(newest)
  const sentAt = send?.acceptedSequence
  if (send?.reason !== DISPATCH_DOUBT_PROVIDER_EXITED || !sentAt) {
    return null
  }
  const cleared = (await reads.contextFloor())?.sequence ?? 0
  const { answer: askedSince } = await reads.input({ kind: 'accepted-after', sequence: sentAt })
  return askedSince || cleared > sentAt ? null : agentJournalSubmissionKey(send.clientMessageId)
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
    // Or its newest request cut short, which its conversation reads as failed.
    const cut = await cutRequestItemId(journal.reads)
    if (
      !cut ||
      (conversation &&
        !conversationHeardTurn(conversation, await turnOpenerOf(chat, sessionId, cut)))
    ) {
      return false
    }
    // A send admitted during those reads moved the chat on; a person's Stop, read last, holds.
    return (
      !(await busy()) &&
      (await cutRequestItemId(journal.reads)) === cut &&
      !(await journal.queuedMessages.pauses()).some((pause) => pause.reason === 'stopped')
    )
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
