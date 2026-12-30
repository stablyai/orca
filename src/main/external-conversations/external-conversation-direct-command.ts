// Words Orca acts on itself when a person sends them alone in their direct message with a bot.
import {
  SYSTEM_NOTE_TURN,
  type JournalConnectorFilledReply
} from '#shared/agent-session/journal/journal-connector-reply'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionWriteNoticeParts,
  agentSessionWriteNoticeSentences
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentSessionWriteFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '#shared/agent-session/failures/agent-session-write-notice-copy'
import { joinSentences } from '#shared/text/sentence-joining'
import { agentFailureSay } from '../notifications/agent-failure-notification-body'
import { fillNotificationPlaceholders } from '../notifications/notification-options'
import { directCommandWord, isCompactCommand } from '#shared/connectors/direct-command-word'
import { isSlackDirectMessage } from '#shared/connectors/slack-direct-message'
import { slackPlaceOfRef } from '#shared/connectors/slack-place'
import { translateMain } from '../bots/shared-with-me/shared-bot-host-answers'
import { enqueueLocalFilledReply, localReplyJournal } from '../local-connectors/disconnect-replies'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatRecordEmpty } from '../runtime/rpc/methods/bots/chats/chat-list'
import { readAwaitedQuestion } from './external-conversation-async-questions'
import { chatHasWork, type ConversationChatHost } from './external-conversation-chat'
import type { ConnectorMessage, ConversationKey } from './external-conversation-types'

export const notStartedOver = () =>
  translateMain(
    'bots.chat.notStartedOver',
    'Still working on the last request or waiting for an answer. Send !new again after that.'
  )
export const startedOver = () => translateMain('bots.chat.startedOver', 'New chat started.')
export const cannotCompact = () =>
  translateMain(
    'bots.chat.cannotCompact',
    'This agent can’t sum up a chat. In a direct message, !new starts a new one.'
  )
export const compacted = () => translateMain('bots.chat.compacted', 'Chat summed up.')
export const nothingToCompact = () =>
  translateMain('bots.chat.nothingToCompact', 'Nothing to sum up yet.')
// The shared words name the app's own `/compact`.
const asTyped = (words: string) => words.replace(/\/(?=compact\b|\{\{command\}\})/g, '!')
const sayFailure = agentFailureSay(
  (key, english) => asTyped(translateMain(key, english)),
  fillNotificationPlaceholders
)
/** Why the chat could not take or finish `!compact`. */
export const compactFailed = (failure: AgentSessionFailureFact) =>
  agentSessionFailureSentence(failure, 'row', { command: 'compact' }, sayFailure)
export const compactRefused = (failure: AgentSessionWriteFailure) =>
  joinSentences(
    agentSessionWriteNoticeSentences(
      agentSessionWriteNoticeParts(failure, 'compact'),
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
export const compactCut = () =>
  translateMain(
    'bots.chat.compactCut',
    'Stopped before the chat was summed up. Send !compact again.'
  )

/** The command a message is, from a person. `!new` is one only outside a thread or topic of a direct message. */
export function directCommandOf(
  { source, externalId }: ConversationKey,
  message: Partial<ConnectorMessage>
) {
  const { asker, reply, images, notAnAnswer } = message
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
  // Without the reply outbox Orca has no way to answer it, so the agent reads the words.
  const ordinary = !asker || !reply || images?.length || notAnAnswer || asker.app || asker.via
  if (ordinary) {
    return null
  }
  if (isCompactCommand(source, asker.text)) {
    return 'compact'
  }
  const isNew =
    main && asker.place.kind === 'direct_message' && directCommandWord(asker.text) === 'new'
  return isNew ? 'new' : null
}

/** Whether the chat runs a turn, or waits for an answer to a question of its own, or may (no read). */
export async function chatIsHeld(
  chats: ConversationChatHost | undefined,
  sessionId: string,
  signal: AbortSignal
): Promise<boolean> {
  const chat = await chats?.ensure()
  if (!chat?.deps.store.getConversation(sessionId)) {
    return false
  }
  let unread = false
  const asked = await readAwaitedQuestion(chat, sessionId, signal, () => (unread = true))
  return unread || Boolean(asked) || (await chatHasWork(chat, sessionId))
}

/** What `!compact` runs as; `refused` where the chat's agent can't, null for any other message. */
export async function compactOf(
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string,
  message: Partial<ConnectorMessage>
): Promise<'refused' | { instructions?: string } | null> {
  if (directCommandOf(key, message) !== 'compact') {
    return null
  }
  const { agents, store } = (await chats?.ensure())?.deps ?? {}
  const provider = store?.getConversation(sessionId)?.provider
  if (!provider || !agents) {
    return null
  }
  const can = agents.capabilities(provider)
  const instructions = message.asker!.text.trim().slice('!compact'.length).trim()
  if (!can?.compact) {
    return 'refused'
  }
  // An agent that would drop the words reads them as a message.
  return !instructions ? {} : can.compactInstructions ? { instructions } : null
}

/** Whether a message is a command its chat takes, so an open question is not answered by it. */
export const answersNothing = async (
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string | undefined,
  message: Partial<ConnectorMessage>
): Promise<boolean> =>
  directCommandOf(key, message) === 'new' ||
  (sessionId !== undefined && (await compactOf(chats, key, sessionId, message)) !== null)

/** Whether nobody has written in the chat yet. */
export function chatIsEmpty(sessionId: string): boolean {
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  return Boolean(record && botChatRecordEmpty(record))
}

/** Answers in Orca's own words, through the outbox every chat app posts from. */
export const sayInOrcasWords = (
  { source, externalId }: ConversationKey,
  sessionId: string,
  { account, bindingId, deliveryId }: { account: string; bindingId?: string; deliveryId: string },
  prose: string,
  outcome?: JournalConnectorFilledReply['outcome']
): Promise<boolean> =>
  enqueueLocalFilledReply(localReplyJournal(), {
    account,
    ...(bindingId ? { bindingId } : {}),
    deliveryId,
    conversation: { source, externalId },
    sessionId,
    prose,
    ...(outcome ? { outcome } : {}),
    filledAt: Date.now(),
    turnStartedAt: SYSTEM_NOTE_TURN
  })
