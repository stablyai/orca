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

/** The command a message is: its words alone, from a person, outside a thread or topic. */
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
  const ordinary = !main || !reply || images?.length || notAnAnswer || asker?.app || asker?.via
  return ordinary || asker?.place.kind !== 'direct_message' ? null : directCommandWord(asker.text)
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

/** Answers a held chat's `!new` in Orca's own words, through the outbox every chat app posts from. */
export const sayNotStartedOver = (
  { source, externalId }: ConversationKey,
  sessionId: string,
  { reply, deliveryId }: ConnectorMessage & { deliveryId: string }
): Promise<boolean> =>
  enqueueLocalFilledReply(localReplyJournal(), {
    account: reply!.account,
    ...(reply!.bindingId ? { bindingId: reply!.bindingId } : {}),
    deliveryId,
    conversation: { source, externalId },
    sessionId,
    prose: translateMain(
      'bots.chat.notStartedOver',
      'I’m still working on your last request or waiting for your answer. Send !new again after that.'
    ),
    filledAt: Date.now(),
    // Before any turn, so the one still running keeps its working sign.
    turnStartedAt: 0
  })
