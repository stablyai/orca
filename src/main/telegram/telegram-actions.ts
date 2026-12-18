// What `orca telegram` does once its target is resolved: posts, files, edits, deletes, reactions, pins.
import type {
  TelegramPostedMessage,
  TelegramPostResult,
  TelegramRefView
} from '../../shared/telegram-actions-contract'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { telegramActionFailure } from './telegram-action-error'
import {
  requireTelegramMessage,
  telegramPlaceView,
  type TelegramActionHost,
  type TelegramPlace
} from './telegram-action-target'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { TELEGRAM_UPLOAD_TIMEOUT_MS } from './telegram-bot-api'
import {
  chunkTelegramHtml,
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_CAPTION_CHARS,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import { sendAsPhotoOrDocument } from './telegram-outbound-files'

type Formatted = { text: string; parseMode?: 'HTML' }

const invalid = (message: string) => new ConnectorActError('connector_invalid_request', message)

/** Telegram HTML, or the same words plain when Telegram can't read the HTML. */
async function withPlainFallback<T>(html: string, send: (body: Formatted) => Promise<T>) {
  try {
    return await send({ text: html, parseMode: 'HTML' })
  } catch (error) {
    if (error instanceof TelegramApiError && error.kind === 'entity_parse') {
      return send({ text: stripTelegramHtml(html) })
    }
    throw error
  }
}

function formatted(text: string, maxChars: number, tooLong: string): string {
  const html = markdownToTelegramHtml(text)
  const { length } = stripTelegramHtml(html)
  if (length === 0) {
    throw invalid('The text is empty.')
  }
  if (length > maxChars) {
    throw invalid(`${tooLong} takes up to ${maxChars} characters; this has ${length}.`)
  }
  return html
}

const destination = (place: TelegramPlace) => ({
  chatId: place.chatId,
  messageThreadId: place.threadId,
  ...(place.messageId === undefined
    ? {}
    : { replyToMessageId: place.messageId, explicitReply: true })
})

/** The posted message's own address, remembered as the bot's so it may edit or delete it later. */
async function recordPost(
  host: TelegramActionHost,
  place: TelegramPlace,
  message: TelegramMessage
): Promise<TelegramPostedMessage> {
  const { link, chatId, label } = place
  const messageId = message.message_id
  // A reply lands in its message's topic; in a plain group the id names a reply chain, not a topic.
  const threadId = message.is_topic_message === true ? message.message_thread_id : place.threadId
  await host.stateStore
    .recordPostedMessage(link.telegramBotId, chatId, messageId)
    .catch((error: unknown) => console.warn('[telegram] could not record a post', error))
  return {
    ...telegramPlaceView({ link, chatId, label, threadId, messageId }),
    chatId,
    messageId,
    ...(threadId === undefined ? {} : { threadId })
  }
}

export async function postTelegramText(
  host: TelegramActionHost,
  place: TelegramPlace,
  text: string,
  files: readonly OutboundFileItem[]
): Promise<TelegramPostResult> {
  const chunks = chunkTelegramHtml(markdownToTelegramHtml(text), TELEGRAM_MAX_MESSAGE_CHARS)
  if (chunks.length === 0) {
    throw invalid('The text is empty.')
  }
  const sent: TelegramPostedMessage[] = []
  const sentFiles: { name: string; ref: string }[] = []
  const failure = (error: unknown, what: string) =>
    telegramActionFailure(error, {
      at: place,
      kind: 'post',
      what,
      posted: [
        ...sent.map(({ ref }) => ref),
        ...sentFiles.map(({ name, ref }) => `${name} (${ref})`)
      ]
    })
  // Only the first message is the reply; the rest follow it, in the topic it landed in.
  let next = place
  for (const html of chunks) {
    try {
      const message = await place.link.client.sendMessageWithHtmlFallback({
        ...destination(next),
        html,
        plainFallback: stripTelegramHtml(html),
        disableWebPagePreview: true
      })
      const post = await recordPost(host, next, message)
      sent.push(post)
      next = { ...place, threadId: post.threadId, messageId: undefined }
    } catch (error) {
      throw failure(error, 'the post')
    }
  }
  for (const file of files) {
    try {
      const { ref } = await sendTelegramFile(host, next, file)
      sentFiles.push({ name: file.name, ref })
    } catch (error) {
      throw failure(error, file.name)
    }
  }
  return {
    ...sent[0]!,
    ...(sent.length > 1 ? { more: sent.slice(1).map(({ ref }) => ref) } : {}),
    ...(sentFiles.length > 0 ? { files: sentFiles } : {})
  }
}

export async function attachTelegramFile(
  host: TelegramActionHost,
  place: TelegramPlace,
  file: OutboundFileItem,
  text: string | undefined
): Promise<TelegramPostResult> {
  const caption =
    text === undefined
      ? undefined
      : formatted(
          text,
          TELEGRAM_MAX_CAPTION_CHARS,
          "Nothing was posted: post longer words with `orca telegram post --file`. A file's text"
        )
  try {
    return await sendTelegramFile(host, place, file, caption)
  } catch (error) {
    throw telegramActionFailure(error, { at: place, kind: 'post', what: file.name })
  }
}

async function sendTelegramFile(
  host: TelegramActionHost,
  place: TelegramPlace,
  file: OutboundFileItem,
  caption?: string
) {
  const { client } = place.link
  const outcome = await sendAsPhotoOrDocument(file, ({ photo, blob }) => {
    const send = (body?: Formatted) => {
      const upload = {
        ...destination(place),
        filename: file.name,
        timeoutMs: TELEGRAM_UPLOAD_TIMEOUT_MS,
        ...(body ? { caption: body.text, parseMode: body.parseMode } : {})
      }
      return photo
        ? client.sendPhoto({ ...upload, photo: blob })
        : client.sendDocument({ ...upload, document: blob })
    }
    return caption === undefined ? send() : withPlainFallback(caption, send)
  })
  if ('reason' in outcome) {
    throw outcome.error ?? invalid(`${file.name} can't be read.`)
  }
  return recordPost(host, place, outcome.message)
}

/** Telegram would let a bot delete what others wrote in a DM, so only its own posts pass. */
function requireOwnPost(host: TelegramActionHost, target: TelegramPlace, verb: string) {
  const place = requireTelegramMessage(target)
  const { link, chatId, messageId } = place
  if (!host.stateStore.isPostedMessage(link.telegramBotId, chatId, messageId)) {
    throw new ConnectorActError(
      'connector_refused',
      `A bot may ${verb} only what it posted with \`orca telegram post\` or \`attach\`, and that message isn't one of those.`
    )
  }
  return place
}

const apiFailure = (error: unknown, description: RegExp) =>
  error instanceof TelegramApiError && description.test(error.description)

export async function editTelegramMessage(
  host: TelegramActionHost,
  target: TelegramPlace,
  text: string
): Promise<TelegramRefView> {
  const place = requireOwnPost(host, target, 'edit')
  const { chatId, messageId } = place
  const { client } = place.link
  const html = formatted(text, TELEGRAM_MAX_MESSAGE_CHARS, 'An edited message')
  try {
    await withPlainFallback(html, (body) =>
      client.editMessageText({ chatId, messageId, ...body, disableWebPagePreview: true })
    )
      .catch((error: unknown) => {
        if (!apiFailure(error, /no text in the message to edit/i)) {
          throw error
        }
        // A file's words are its caption.
        formatted(text, TELEGRAM_MAX_CAPTION_CHARS, "A file's text")
        return withPlainFallback(html, ({ text: caption, parseMode }) =>
          client.editMessageCaption({ chatId, messageId, caption, parseMode })
        )
      })
      .catch((error: unknown) => {
        // It already says that.
        if (!apiFailure(error, /message is not modified/i)) {
          throw error
        }
      })
  } catch (error) {
    throw telegramActionFailure(error, { at: place, kind: 'change', what: 'the edit' })
  }
  return telegramPlaceView(place)
}

export async function deleteTelegramMessage(
  host: TelegramActionHost,
  target: TelegramPlace
): Promise<TelegramRefView> {
  const place = requireOwnPost(host, target, 'delete')
  return onMessage(place, 'the delete', ({ client }, address) => client.deleteMessage(address))
}

export function reactInTelegram(
  target: TelegramPlace,
  emoji: string | undefined
): Promise<TelegramRefView> {
  // Telegram names its reactions without the emoji variation selector (❤, not ❤️).
  const reaction = emoji?.replaceAll('\uFE0F', '')
  return onMessage(target, 'the reaction', ({ client }, address) =>
    client.setMessageReaction({ ...address, emoji: reaction })
  )
}

export function pinInTelegram(target: TelegramPlace, unpin: boolean): Promise<TelegramRefView> {
  return onMessage(target, unpin ? 'the unpin' : 'the pin', ({ client }, address) =>
    unpin ? client.unpinChatMessage(address) : client.pinChatMessage(address)
  )
}

async function onMessage(
  target: TelegramPlace,
  what: string,
  act: (
    link: TelegramPlace['link'],
    address: { chatId: number; messageId: number }
  ) => Promise<unknown>
): Promise<TelegramRefView> {
  const place = requireTelegramMessage(target)
  try {
    await act(place.link, { chatId: place.chatId, messageId: place.messageId })
  } catch (error) {
    throw telegramActionFailure(error, { at: place, kind: 'change', what })
  }
  return telegramPlaceView(place)
}
