// `orca telegram post`: one message from the bot, sent now so its ref can be printed.
import type { TelegramPostResult } from '../../shared/telegram-actions-contract'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramContact } from './telegram-contacts'
import {
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import { formatTelegramRef, type TelegramRef } from './telegram-ref'

function requireLength(length: number, what: string): void {
  if (length > TELEGRAM_MAX_MESSAGE_CHARS) {
    throw new ConnectorActError(
      'connector_invalid_request',
      `A Telegram message takes up to ${TELEGRAM_MAX_MESSAGE_CHARS} characters; ${what} ${length}. Split it into several posts.`
    )
  }
}

export async function postToTelegram(
  { telegramBotId, client, chatId, label }: TelegramContact,
  ref: TelegramRef | undefined,
  text: string
): Promise<TelegramPostResult> {
  // Before the conversion too: a table's cards repeat its headers, so a long one can fill memory.
  requireLength(text.length, 'this has')
  const html = markdownToTelegramHtml(text)
  const plainFallback = stripTelegramHtml(html)
  requireLength(plainFallback.length, 'with its tables written out, this has')
  if (plainFallback.length === 0) {
    throw new ConnectorActError('connector_invalid_request', 'The text is empty.')
  }
  const message = await client
    .sendMessageWithHtmlFallback({
      chatId,
      html,
      plainFallback,
      messageThreadId: ref?.threadId,
      replyToMessageId: ref?.messageId,
      explicitReply: true,
      disableWebPagePreview: true
    })
    .catch((error: unknown) => {
      throw postFailure(error, label)
    })
  // A reply lands in its message's topic.
  const threadId = message.is_topic_message === true ? message.message_thread_id : ref?.threadId
  const messageId = message.message_id
  return {
    ref: formatTelegramRef({ telegramBotId, chatId, threadId, messageId }),
    label,
    chatId,
    messageId,
    ...(threadId === undefined ? {} : { threadId })
  }
}

function postFailure(error: unknown, label: string): unknown {
  if (!(error instanceof TelegramApiError)) {
    return error
  }
  const { kind, httpStatus, description, retryAfterSec } = error
  // Only a 4xx says no: a 200 whose body was cut off may have posted too.
  if (httpStatus < 400 || httpStatus >= 500) {
    return new ConnectorActError(
      'connector_post_unknown',
      "Telegram didn't answer, so the post may have gone through. Check the chat before trying again."
    )
  }
  if (kind === 'rate_limit') {
    return new ConnectorActError(
      'connector_unavailable',
      `Telegram asks this bot to wait ${retryAfterSec ? `${retryAfterSec} seconds` : 'a moment'}. Nothing was posted.`
    )
  }
  if (kind === 'unauthorized') {
    return new ConnectorActError(
      'connector_not_connected',
      "Telegram no longer takes this bot's token. Ask your owner to reconnect it under Connectors → Telegram."
    )
  }
  return new ConnectorActError(
    'connector_refused',
    /chat not found|can'?t initiate conversation/i.test(description)
      ? `${label} can't be messaged yet: they have to message this bot in Telegram first.`
      : `Telegram refused the post: ${description.replace(/\.$/, '')}.`
  )
}
