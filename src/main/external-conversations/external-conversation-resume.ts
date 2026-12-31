import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentTurnVerdict } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { NOT_FAILED_REFUSAL } from '#shared/connectors/connector-cloud-contract'
import { DISPATCH_DOUBT_PROVIDER_EXITED } from '../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import { journalDomainAdmittedPersonal } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import type { ConversationChat, ConversationChatHost } from './external-conversation-chat'
import { refused, type ConnectorMessage, type Delivery } from './external-conversation-types'
import type { LinkedConversation } from './external-conversation-links'
import { conversationHeardTurn } from './external-conversation-restart-cuts'

type ChatJournal = Awaited<ReturnType<ConversationChat['conversation']>>['journal']
type JournalReads = ChatJournal['reads']
type LostSend = { itemId: string; fence: number; sentAt: number; askedAt: number }
type CutRequest = { itemId: string; lost?: LostSend }

/** The chat's newest request, when Orca's own end or its agent's death cut it: its conversation reads
 *  both as failed. None once anything newer was asked, however that ended. A person's Stop is a
 *  cancellation, so never this. */
async function cutRequest(reads: JournalReads): Promise<CutRequest | null> {
  const orcaCut = await reads.orcaStopCut()
  if (orcaCut) {
    return { itemId: orcaCut.turnItemId }
  }
  const { turn: item, movedOn } = await reads.restartCut()
  const turn = readAgentJournalTurn(item?.body)
  const verdict =
    turn && agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })
  const cutTurn = item && verdict === 'interruption' ? { itemId: item.itemId } : null
  if (item && !movedOn) {
    return cutTurn
  }
  const lost = await lostSend(reads)
  // Sent into the turn that died with it, it is that turn's.
  return lost && cutTurn && (await reads.itemFence(cutTurn.itemId)) === lost.fence
    ? cutTurn
    : lost && { itemId: lost.itemId, lost }
}

/** The chat's newest send, when its agent exited before opening a turn for it. `askedAt`: the first
 *  send that exit lost, which dates the turn its conversation was told of. */
async function lostSend(reads: JournalReads): Promise<LostSend | null> {
  const { ids } = await reads.input({ kind: 'recovered-unknown-ids' })
  const sends = (await Promise.all(ids.map((id) => reads.submission(id)))).filter(
    (send) => send?.reason === DISPATCH_DOUBT_PROVIDER_EXITED
  )
  const newest = sends.at(-1)
  const sentAt = newest?.acceptedSequence
  if (!newest || !sentAt || ((await reads.contextFloor())?.sequence ?? 0) > sentAt) {
    return null
  }
  const { answer: askedSince } = await reads.input({ kind: 'accepted-after', sequence: sentAt })
  const together = sends.flatMap((send) => (send?.fence === newest.fence ? [send.submittedAt] : []))
  return askedSince
    ? null
    : {
        itemId: agentJournalSubmissionKey(newest.clientMessageId),
        fence: newest.fence,
        sentAt,
        askedAt: Math.min(...together)
      }
}

/** The cut request, unless the queue stands on a person's Stop: only one made after that Stop, and
 *  lost before it could lift it, passes. */
async function unstoppedCut({ reads, queuedMessages }: ChatJournal): Promise<CutRequest | null> {
  const stop = (await queuedMessages.pauses()).find((pause) => pause.reason === 'stopped')
  const cut = await cutRequest(reads)
  const afterStop = cut?.lost && cut.lost.sentAt > (stop?.since?.sequence ?? Infinity)
  return stop && !afterStop ? null : cut
}

/** The sends a turn's messages were. */
async function sendsOf(reads: JournalReads, messages: readonly AgentJournalRenderItem[] | null) {
  const inputs = await Promise.all(
    (messages ?? []).map(({ itemId }) => reads.input({ kind: 'input-for-item', itemId }))
  )
  return inputs.flatMap(({ submission }) => submission ?? [])
}

/** Whether a turn's request was asked after `turnId`, the start of the turn a press was offered for,
 *  so is another one. */
const askedAfter = (sends: readonly AgentJournalSubmission[], turnId: number): boolean =>
  sends.length > 0 && Math.min(...sends.map((send) => send.submittedAt)) > turnId

/** Whether a person asked it, from anywhere: another agent's mail and Orca's own Continue are not. */
async function askedByPerson(
  { queuedMessages }: ChatJournal,
  send: AgentJournalSubmission
): Promise<boolean> {
  if (send.source || send.origin === 'client') {
    return send.source?.kind !== 'agent'
  }
  // A queued message's own send names no source.
  const card = send.queuedMessageId ? await queuedMessages.get(send.queuedMessageId) : null
  return card !== null && journalDomainAdmittedPersonal(card)
}

/** Whether a chat paused on a failure since `failedAt` was asked another request than the press was
 *  for. One that never ran leaves that pause in place. */
async function failedOnAnother(
  journal: ChatJournal,
  failedAt: number,
  messagesOf: (itemId: string) => Promise<readonly AgentJournalRenderItem[] | null>,
  turnId: number
): Promise<boolean> {
  const { reads } = journal
  const { turn } = await reads.restartCut()
  const sends = turn ? await sendsOf(reads, await messagesOf(turn.itemId)) : []
  const sequence = Math.min(failedAt, ...sends.map((send) => send.acceptedSequence ?? failedAt))
  const later = await reads.input({ kind: 'accepted-inputs-after', sequence })
  const unrun = later.submissions.filter(
    (send) => send.dispatchState !== 'accepted' && send.submittedAt > turnId
  )
  const others = askedAfter(sends, turnId) ? [...sends, ...unrun] : unrun
  return (await Promise.all(others.map((send) => askedByPerson(journal, send)))).includes(true)
}

/** Idle with its newest turn failed and not resumed: what a thread's Resume continues. As a person's
 *  message the continue lifts the queue's pause, so what waited there runs after it. An unreadable
 *  chat is taken as not. `conversation`: the thread pressing it, which only continues a
 *  cut request it heard (a shared chat's turn begun in Orca is not its to continue). */
async function chatAwaitsResume(
  chat: ConversationChat | null,
  sessionId: string,
  turnId: number,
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
    const { reads } = journal
    const attributionOf = async (id: string) =>
      (await chat.journalReads(sessionId)).turnAttribution(id, Number.MAX_SAFE_INTEGER)
    const pauses = await journal.queuedMessages.pauses()
    // Any failed pause, including one that lets other agents' mail run past it (#47220).
    const failed = pauses.find((pause) => pause.reason === 'failed')
    if (failed && !pauses.some((pause) => pause.reason === 'stopped')) {
      return !(await failedOnAnother(
        journal,
        failed.since?.sequence ?? 0,
        async (itemId) => (await attributionOf(itemId)).messages,
        turnId
      ))
    }
    const cut = await unstoppedCut(journal)
    if (!cut) {
      return false
    }
    const { opener, messages } = await attributionOf(cut.itemId)
    if (cut.lost ? cut.lost.askedAt > turnId : askedAfter(await sendsOf(reads, messages), turnId)) {
      return false
    }
    if (conversation && !conversationHeardTurn(conversation, opener)) {
      return false
    }
    // A send or Stop admitted during those reads moved the chat on.
    return !(await busy()) && (await unstoppedCut(journal))?.itemId === cut.itemId
  } catch {
    return false
  }
}

/** A resume to a chat resumed, answered or replaced since its press: refused, never run twice. The
 *  chat host is installed first, as a delivery does, so one not yet opened since a restart counts. */
export async function resumeRefusal(
  message: Pick<ConnectorMessage, 'resume'>,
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
  return (await chatAwaitsResume(chat, sessionId, message.resume.turnId, conversation))
    ? null
    : refused(NOT_FAILED_REFUSAL)
}
