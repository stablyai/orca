// Words Orca acts on itself when a person sends them alone in their direct message with a bot.
import { directCommandWord } from '#shared/connectors/direct-command-word'
import { isSlackDirectMessage } from '#shared/connectors/slack-direct-message'
import { slackPlaceOfRef } from '#shared/connectors/slack-place'
import { translateMain } from '../bots/shared-with-me/shared-bot-host-answers'
import { enqueueLocalFilledReply, localReplyJournal } from '../local-connectors/disconnect-replies'
import { readAwaitedQuestion } from './external-conversation-async-questions'
import { chatHasWork, type ConversationChatHost } from './external-conversation-chat'
import type { ConnectorMessage, ConversationKey } from './external-conversation-types'

export const STARTED_OVER_NOTE =
  'They sent `!new`, which starts over with you: this is a new chat, and nothing said before it is in it. Tell them in one short sentence that this is a new chat.'

export const notStartedOver = () =>
  translateMain(
    'bots.chat.notStartedOver',
    'I’m still working on your last request or waiting for your answer. Send !new again after that.'
  )
export const cannotCompact = () =>
  translateMain(
    'bots.chat.cannotCompact',
    'My agent can’t sum up a chat. In a direct message, !new starts a new one.'
  )
export const compacted = () =>
  translateMain(
    'bots.chat.compacted',
    'Done. I summed up this chat, so we can go on with more room.'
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
        : source !== 'lark' || externalId.endsWith(`:${asker?.place.id}`)
  // Without the reply outbox Orca has no way to answer it, so the agent reads the words.
  const ordinary = !asker || !reply || images?.length || notAnAnswer || asker.app || asker.via
  const word = ordinary ? null : directCommandWord(asker.text)
  return word === 'new' && !(main && asker?.place.kind === 'direct_message') ? null : word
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
export function compactOf(
  chats: ConversationChatHost | undefined,
  key: ConversationKey,
  sessionId: string,
  message: ConnectorMessage
): 'refused' | NonNullable<ConnectorMessage['compact']> | null {
  const { agents, store } = chats?.current()?.deps ?? {}
  const provider = store?.getConversation(sessionId)?.provider
  if (!provider || !agents || directCommandOf(key, message) !== 'compact') {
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

/** Answers in Orca's own words, through the outbox every chat app posts from. */
export const sayInOrcasWords = (
  { source, externalId }: ConversationKey,
  sessionId: string,
  { reply, deliveryId }: ConnectorMessage & { deliveryId: string },
  prose: string
): Promise<boolean> =>
  enqueueLocalFilledReply(localReplyJournal(), {
    account: reply!.account,
    ...(reply!.bindingId ? { bindingId: reply!.bindingId } : {}),
    deliveryId,
    conversation: { source, externalId },
    sessionId,
    prose,
    filledAt: Date.now(),
    // Before any turn, so the one still running keeps its working sign.
    turnStartedAt: 0
  })
