// Words Orca acts on itself when a person sends them alone in their direct message with a bot.
import { createHash } from 'node:crypto'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  agentSessionWriteNoticeParts,
  agentSessionWriteNoticeSentences
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionRefusalFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import {
  AGENT_SESSION_WRITE_NOTICE_COPY,
  type AgentSessionWriteNoticePart
} from '#shared/agent-session/failures/agent-session-write-notice-copy'
import { structuredAgentSessionCommandWriteRefusalCause } from '#shared/agent-session/failures/structured-agent-session-command-refusal-cause'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { CHAT_GONE_REFUSAL } from '#shared/connectors/connector-cloud-contract'
import { heldConversationCommandParts } from '#shared/native-chat/input/commands/structured-conversation-command-hold'
import { NATIVE_CHAT_NOTICE_COPY } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { joinSentences } from '#shared/text/sentence-joining'
import { SYSTEM_NOTE_TURN } from '#shared/agent-session/journal/journal-connector-reply'
import { directCommandWord } from '#shared/connectors/direct-command-word'
import { isSlackDirectMessage } from '#shared/connectors/slack-direct-message'
import { slackPlaceOfRef } from '#shared/connectors/slack-place'
import { translateMain } from '../bots/shared-with-me/shared-bot-host-answers'
import { enqueueLocalFilledReply, localReplyJournal } from '../local-connectors/disconnect-replies'
import { agentFailureSay } from '../i18n/agent-failure-say'
import { refusalOf } from './external-conversation-chain'
import { callerFor, envelope, type ConversationChatHost } from './external-conversation-chat'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

/** The command a message is: its words alone, from a person, outside a thread or topic. */
export function directCommandOf(
  { source, externalId }: ConversationKey,
  message: Partial<ConnectorMessage>
) {
  const { asker, images, notAnAnswer } = message
  const main =
    source === 'slack'
      ? isSlackDirectMessage({
          source,
          externalId,
          slackPlace: slackPlaceOfRef(asker?.messageRef) ?? undefined
        })
      : source === 'telegram'
        ? externalId.endsWith(':dm')
        : source === 'plugin'
          ? externalId.endsWith(':direct')
          : source !== 'lark' || externalId.endsWith(`:${asker?.place.id}`)
  const ordinary = !main || images?.length || notAnAnswer || asker?.app || asker?.via
  return ordinary || asker?.place.kind !== 'direct_message' ? null : directCommandWord(asker.text)
}

// The app's words name its own commands.
const asTyped = (words: string) =>
  words.replace(/\/clear\b/g, '!new').replace(/\/(?=compact\b|\{\{command\}\})/g, '!')
const sayFailure = agentFailureSay((key, english) => asTyped(translateMain(key, english)))

/** Why the chat did not take a command, in the app's words. */
const commandRefused = (parts: readonly AgentSessionWriteNoticePart[]): string =>
  joinSentences(
    agentSessionWriteNoticeSentences(
      parts,
      (part) =>
        asTyped(
          translateMain(
            `components.native-chat.writeNotice.${part}`,
            AGENT_SESSION_WRITE_NOTICE_COPY[part]
          )
        ),
      sayFailure
    )
  )

/** The operation a delivery asks for: the same one when a plugin's inbox sends it again as `id/2`. */
const deliveryOperationId = ({ source, externalId }: ConversationKey, deliveryId: string) => {
  const first = source === 'plugin' ? deliveryId.split('/', 2).join('/') : deliveryId
  const digest = createHash('sha256').update(JSON.stringify([source, externalId, first]))
  return createStructuredAgentSessionOperationId(() => digest.digest('hex').slice(0, 32))
}

/** `!new` is the app's `/clear`, with its admission: null once cleared, else why not. */
export async function clearChat(
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string,
  deliveryId: string,
  signal: AbortSignal
): Promise<string | Delivery | null> {
  const chat = await chats?.ensure()
  if (!chat) {
    return refused('agent_not_reachable')
  }
  const fields = agentSessionConversationCommandFields('clear')
  // Delivered again, it is the clear it was, which the host then only replays.
  const id = deliveryOperationId(key, deliveryId)
  const last = chat.deps.store.getConversation(sessionId)?.conversationCommand?.operationId
  const operationId = last?.slice(-32) === id.slice(-32) ? last : id
  const mutation = envelope(
    chat,
    { sessionId },
    'agentSession.conversationCommand',
    fields,
    operationId
  )
  if (!mutation) {
    return refused(CHAT_GONE_REFUSAL)
  }
  if (signal.aborted) {
    return refused(refusalOf(signal))
  }
  const caller = callerFor({ sessionId })
  const params = { envelope: mutation, command: 'clear', userSend: true } as const
  try {
    const result = await chat.conversationCommand(caller, params)
    if (result.ok) {
      return null
    }
    if (result.refusal.details?.reason === 'journalStorageFull') {
      return refused('disk_full')
    }
    const failure = agentSessionRefusalFailure(result.refusal)
    // In the composer's order: background tasks, then a question, then the turn it holds.
    const asks = (await chat.currentWork(sessionId))?.hasActionablePrompt()
    const cause = structuredAgentSessionCommandWriteRefusalCause(failure)
    const hold = chat.hasChildWorkOpen(sessionId) ? 'background' : asks ? 'prompt' : cause
    return commandRefused(
      hold && hold !== 'retry'
        ? heldConversationCommandParts('clear', hold)
        : agentSessionWriteNoticeParts(failure, 'clear')
    )
  } catch {
    return { outcome: 'unknown', reason: 'writer_failed' }
  }
}

export const cleared = () =>
  translateMain(
    'components.native-chat.notices.contextCleared',
    NATIVE_CHAT_NOTICE_COPY.contextCleared
  )

/** Answers in Orca's own words, through the outbox every chat app posts from. */
export const sayInOrcasWords = (
  { source, externalId }: ConversationKey,
  sessionId: string,
  { account, bindingId, deliveryId }: { account: string; bindingId?: string; deliveryId: string },
  prose: string
): Promise<boolean> =>
  enqueueLocalFilledReply(localReplyJournal(), {
    account,
    ...(bindingId ? { bindingId } : {}),
    deliveryId,
    conversation: { source, externalId },
    sessionId,
    prose,
    filledAt: Date.now(),
    turnStartedAt: SYSTEM_NOTE_TURN
  })
