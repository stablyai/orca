// A conversation's message sent into its native chat, with the messages of the conversation that
// failed to start carried ahead of it (external-conversation-returned-carry).
import { randomUUID } from 'node:crypto'
import { leaveEligibleBatch } from './external-conversation-leave-eligibility'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { connectorAskerPrompt, connectorPlainMessages } from '../../shared/connector-asker-prompt'
import { CHAT_GONE_REFUSAL } from '../../shared/connectors/connector-cloud-contract'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import type {
  BotThreadSwitch,
  PendingSwitchCommitHandle
} from './external-conversation-chat-delivery'
import { refusalOf } from './external-conversation-chain'
import { storedConnectorAsker } from '../../shared/connector-message-asker'
import { rejectedSendRefusal } from './external-conversation-failure'
import {
  carriedFields,
  NOTHING_CARRIED,
  readCarriedMessages,
  type CarriedMessages
} from './external-conversation-returned-carry'
import { callerFor, type ConversationChat } from './external-conversation-chat'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { refused, type ConnectorMessage, type Delivery } from './external-conversation-types'

/** Sent as a person's message would be: a busy chat takes it into the running turn. A bot's is
 *  labelled with who asked, where and what came before; the chat shows the message alone. Its
 *  conversation's messages that failed to start go first, in the same turn
 *  (external-conversation-returned-carry). */
export async function deliverToChat(
  chat: ConversationChat | null,
  link: ExternalConversationLink,
  // admitted: told the moment the chat takes the message, before its turn can begin; what it
  // returns takes that back when the writer then refused the attempt.
  delivery: ConnectorMessage & {
    signal: AbortSignal
    admitted?: () => (() => void) | void
    deliveryId?: string
    images?: readonly string[]
    resolveSwitch?: BotThreadSwitch['resolve']
    bindingValid?: () => boolean
  }
): Promise<Delivery> {
  if (!chat) {
    return refused('agent_not_reachable')
  }
  // Its chat was deleted: the conversation may start a new one.
  if (!chat.deps.store.getConversation(link.sessionId)) {
    return refused(CHAT_GONE_REFUSAL)
  }
  let admitted = false
  // What takes back an admission or pending switch marker when the writer refuses the attempt.
  const taken: {
    back?: (() => void) | void
    pendingSwitch?: PendingSwitchCommitHandle | undefined
  } = {}
  const releasePendingSwitch = (): void => {
    taken.pendingSwitch?.release()
    taken.pendingSwitch = undefined
  }
  const rollbackPreAdmission = (): void => {
    try {
      taken.pendingSwitch?.undo()
    } catch (error) {
      console.warn('[connectors] rolling back pending agent switch after refusal failed', {
        sessionId: link.sessionId,
        error
      })
    } finally {
      releasePendingSwitch()
    }
    taken.back?.()
    taken.back = undefined
    admitted = false
  }
  const admit = (pendingSwitch?: PendingSwitchCommitHandle) => {
    if (!admitted) {
      taken.pendingSwitch = pendingSwitch
      try {
        taken.back = delivery.admitted?.()
      } catch (error) {
        rollbackPreAdmission()
        throw error
      }
      admitted = true
    }
  }
  try {
    // A carried card that changed since it was read (a Retry, an edit) refuses the send: read again.
    for (let attempt = 1; ; attempt += 1) {
      const carried =
        link.bot && attempt <= CARRY_READS
          ? await readCarriedMessages(
              chat,
              link,
              delivery.reply?.account,
              delivery.images?.length ?? 0
            )
          : NOTHING_CARRIED
      if (
        delivery.answerAsyncQuestionId &&
        isAsyncQuestionStale(chat, link.sessionId, delivery.answerAsyncQuestionId)
      ) {
        return refused('prompt_not_pending')
      }
      const outcome = await sendConnectorTurn(chat, link, delivery, carried, admit)
      if (
        outcome.kind === 'refused' &&
        carried.cards.length > 0 &&
        outcome.refusal.details?.reason === 'continuationSuperseded'
      ) {
        // Nothing was admitted: a turn the racing Retry starts isn't this delivery's.
        rollbackPreAdmission()
        continue
      }
      if (outcome.kind === 'refused') {
        rollbackPreAdmission()
        return refused(
          outcome.refusal.details?.reason === 'journalStorageFull'
            ? 'disk_full'
            : 'agent_not_reachable'
        )
      }
      const dispatched = outcome.kind === 'sent' ? outcome.submission?.dispatchState : 'accepted'
      if (dispatched === 'rejected') {
        // Why the agent couldn't take it (signed out, not installed…), or that a person's Stop did.
        return await rejectedSendRefusal(
          chat,
          link,
          outcome.kind === 'sent' ? outcome.submission : null
        )
      }
      return dispatched === 'unknown'
        ? { outcome: 'unknown', reason: 'writer_failed' }
        : { outcome: 'accepted' }
    }
  } catch (error) {
    if (admitted) {
      return { outcome: 'unknown', reason: 'writer_failed' }
    }
    if (error instanceof Error && error.message === 'prompt_not_pending') {
      return refused('prompt_not_pending')
    }
    return refused(delivery.signal.aborted ? refusalOf(delivery.signal) : 'agent_not_reachable')
  } finally {
    releasePendingSwitch()
  }
}

// Reads of the carried cards before the message goes alone: each retry follows a person's change.
const CARRY_READS = 3

/** Rejects when in-memory status shows the question already closed; at-rest reads were checked upfront. */
function isAsyncQuestionStale(
  chat: ConversationChat,
  sessionId: string,
  questionId: string
): boolean {
  const summary = chat.readStatusSummary?.(sessionId)
  return summary !== undefined && summary?.awaitsQuestion?.itemId !== questionId
}

async function sendConnectorTurn(
  chat: ConversationChat,
  link: ExternalConversationLink,
  delivery: Parameters<typeof deliverToChat>[2],
  carried: CarriedMessages,
  admit: (pendingSwitch?: PendingSwitchCommitHandle) => void
) {
  const { asker, note, signal } = delivery
  const { text, quoted } = asker
    ? connectorAskerPrompt(link.source, asker, note, delivery)
    : { text: connectorPlainMessages([delivery, ...(delivery.later ?? [])], note), quoted: [] }
  // Its text follows the carried messages' words, as the agent's escaping reads them.
  const carriedWords = messageWords(carried)
  const shift = carriedWords ? carriedWords.length + 1 : 0
  // Kept beside the message for the chat's tag, with only the links a tag may open or fetch.
  const stored = asker ? storedConnectorAsker(link.source, asker) : undefined
  const carriedIds = [...carried.deliveryIds, ...(delivery.reply?.carried ?? [])]
  const directedSlack = [...(carried.directedSlack ?? []), ...(delivery.reply?.directedSlack ?? [])]
  // Re-check abort and binding validity right before switch resolution so cancelled/rebound turns write no pendingAgentSwitch.
  if (signal.aborted) {
    throw new Error(refusalOf(signal))
  }
  if (delivery.bindingValid && !delivery.bindingValid()) {
    throw new Error('binding_changed')
  }
  const fence = chat.deps.store.getConversation(link.sessionId)?.currentFence ?? 0
  const record = delivery.resolveSwitch ? chat.deps.store.getRecord?.(link.sessionId) : null
  const resolvedSwitch = record && delivery.resolveSwitch ? delivery.resolveSwitch(record) : null
  const targetSelection = resolvedSwitch?.selection ?? undefined
  return sendAgentTurn({
    kind: 'structured-session',
    host: chat,
    sessionId: link.sessionId,
    callerKey: callerFor(link).callerKey,
    // Admission is the receipt; the host's feed tells how the turn went.
    budgetMs: 0,
    turn: {
      body: {
        kind: 'message',
        role: 'user',
        // Its images ride as a person's attached ones would; the chat shows them with the message.
        blocks: [
          ...carried.blocks,
          { type: 'text', text },
          ...(delivery.images ?? []).map((path) => ({ type: 'image-ref' as const, path }))
        ],
        // An event no one asked through is the connector's too, so the turn finds its conversation;
        // a bot's message whose asker didn't parse is someone unknown's, never the owner's.
        ...(asker || delivery.memorySource || link.bot ? { origin: 'connector' as const } : {}),
        ...(stored ? { asker: stored } : {}),
        ...(quoted.length
          ? { quoted: quoted.map(([start, end]) => [start + shift, end + shift] as const) }
          : {}),
        // Whose delivery this is, kept with it: a prompt its turn raises is that conversation's.
        ...(link.bot
          ? { connectorConversation: { source: link.source, externalId: link.externalId } }
          : {}),
        ...leaveEligibleBatch(link, asker, [
          ...carried.askers.map((each) => ({ asker: each })),
          ...(delivery.later ?? [])
        ]),
        ...carriedFields(carried),
        // Its reply outbox rows commit with this admission.
        ...(delivery.reply && delivery.deliveryId
          ? {
              connectorDelivery: {
                account: delivery.reply.account,
                conversation: { source: link.source, externalId: link.externalId },
                deliveryId: delivery.deliveryId,
                ...(delivery.reply.bindingId ? { bindingId: delivery.reply.bindingId } : {}),
                ...(carriedIds.length ? { carried: carriedIds } : {}),
                ...(link.bot && directedSlack.length ? { directedSlack } : {})
              }
            }
          : {}),
        ...(delivery.memorySource ? { memorySource: delivery.memorySource } : {})
      },
      operationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: fence,
      delivery: 'now',
      ...(targetSelection ? { targetSelection } : {}),
      personsMessage: true,
      // Runs synchronously at admission, so a disable cannot interleave before the send.
      beforeRun: () => {
        if (signal.aborted) {
          throw new Error(refusalOf(signal))
        }
        if (delivery.bindingValid && !delivery.bindingValid()) {
          throw new Error('binding_changed')
        }
        if (
          delivery.answerAsyncQuestionId &&
          isAsyncQuestionStale(chat, link.sessionId, delivery.answerAsyncQuestionId)
        ) {
          throw new Error('prompt_not_pending')
        }
        admit(resolvedSwitch?.commitPending?.())
      }
    }
  })
}
