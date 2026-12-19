// Which Telegram messages are the bot's own: every `orca telegram` post is recorded, and only those may
// be edited or deleted.
import type { TelegramPostedMessage } from '../../shared/telegram-actions-contract'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import {
  requireTelegramMessage,
  telegramPlaceView,
  type TelegramActionHost,
  type TelegramPlace
} from './telegram-action-target'
import type { TelegramMessage } from './telegram-api-types'

const NOT_SAVED =
  "Posted, but Orca couldn't save that this bot posted it: `orca telegram edit` and `delete` may refuse it later. Don't post it again."

const posterOf = ({ telegramBotId, botId, owner }: TelegramPlace['link']) => ({
  telegramBotId,
  botId,
  ownerUserId: owner?.userId ?? ''
})

/** The posted message's own address, remembered as the bot's so it may edit or delete it later. */
export async function recordPost(
  host: TelegramActionHost,
  place: TelegramPlace,
  message: TelegramMessage
): Promise<TelegramPostedMessage> {
  const { link, chatId } = place
  const messageId = message.message_id
  // A reply lands in its message's topic; in a plain group the id names a reply chain, not a topic.
  const threadId = message.is_topic_message === true ? message.message_thread_id : place.threadId
  // A link disconnected meanwhile has had its records purged; this must not bring them back.
  const saved =
    host.getClient(link.telegramBotId) === link.client &&
    (await host.stateStore.posted.record(posterOf(link), chatId, messageId).then(
      () => true,
      (error: unknown) => {
        console.warn('[telegram] could not record a post', error)
        return false
      }
    ))
  return {
    ...telegramPlaceView({ ...place, threadId, messageId }),
    chatId,
    messageId,
    ...(threadId === undefined ? {} : { threadId }),
    ...(saved ? {} : { note: NOT_SAVED })
  }
}

/** Telegram would let a bot delete what others wrote in a DM, so only its own posts pass. */
export async function requireOwnPost(
  host: TelegramActionHost,
  target: TelegramPlace,
  verb: string
) {
  const place = requireTelegramMessage(target)
  const { link, chatId, messageId } = place
  if (!(await host.stateStore.posted.has(posterOf(link), chatId, messageId))) {
    throw new ConnectorActError(
      'connector_refused',
      `A bot may ${verb} only what it posted with \`orca telegram post\` or \`attach\`, and that message isn't one of those.`
    )
  }
  return place
}
