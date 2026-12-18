// What `orca telegram` does once its target is resolved: posts, files, edits, deletes, reactions, pins.
import {
  TELEGRAM_POST_MAX_MESSAGES,
  type TelegramPostedMessage,
  type TelegramPostResult,
  type TelegramRefView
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
import { withHtmlFallback, type TelegramMessageBody } from './telegram-chat-actions-api'
import {
  chunkTelegramHtml,
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_CAPTION_CHARS,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import { sendAsPhotoOrDocument } from './telegram-outbound-files'

type Words = { html: string; plainFallback: string }
/** Throws once the owner has taken the chat or the link away; asked before every request that posts or edits. */
export type StillAllowed = () => void

const invalid = (message: string) => new ConnectorActError('connector_invalid_request', message)
const emptyText = () => invalid('The text is empty.')
const tooLong = () =>
  invalid(
    `The text is too long: a post takes up to ${TELEGRAM_POST_MAX_MESSAGES} Telegram messages. Send it as a file with \`orca telegram attach\`.`
  )

const MAX_POST_HTML_CHARS = TELEGRAM_POST_MAX_MESSAGES * TELEGRAM_MAX_MESSAGE_CHARS

/** Refused before it is split: a table can grow a thousandfold, enough to stall or crash the host. */
function telegramHtml(text: string): string {
  try {
    const html = markdownToTelegramHtml(text, MAX_POST_HTML_CHARS)
    if (html.length <= MAX_POST_HTML_CHARS) {
      return html
    }
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error
    }
  }
  throw tooLong()
}

function requireLength({ plainFallback: { length } }: Words, maxChars: number, what: string) {
  if (length > maxChars) {
    throw invalid(`${what} takes up to ${maxChars} characters; this has ${length}.`)
  }
}

/** Markdown for one message or caption, which Telegram can't split. */
function oneMessage(text: string, maxChars: number, what: string): Words {
  const html = telegramHtml(text)
  const words = { html, plainFallback: stripTelegramHtml(html) }
  if (words.plainFallback.length === 0) {
    throw emptyText()
  }
  requireLength(words, maxChars, what)
  return words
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
  const { link, chatId } = place
  const messageId = message.message_id
  // A reply lands in its message's topic; in a plain group the id names a reply chain, not a topic.
  const threadId = message.is_topic_message === true ? message.message_thread_id : place.threadId
  // A link disconnected meanwhile has had its records purged; this must not bring them back.
  if (host.getClient(link.telegramBotId) === link.client) {
    await host.stateStore
      .recordPostedMessage(link.telegramBotId, chatId, messageId)
      .then(() => host.stateStore.flush())
      .catch((error: unknown) => console.warn('[telegram] could not record a post', error))
  }
  return {
    ...telegramPlaceView({ ...place, threadId, messageId }),
    chatId,
    messageId,
    ...(threadId === undefined ? {} : { threadId })
  }
}

export async function postTelegramText(
  host: TelegramActionHost,
  place: TelegramPlace,
  text: string,
  files: readonly OutboundFileItem[],
  stillAllowed: StillAllowed
): Promise<TelegramPostResult> {
  const chunks = chunkTelegramHtml(telegramHtml(text), TELEGRAM_MAX_MESSAGE_CHARS)
  if (chunks.length === 0) {
    throw emptyText()
  }
  if (chunks.length > TELEGRAM_POST_MAX_MESSAGES) {
    throw tooLong()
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
      const words = { html, plainFallback: stripTelegramHtml(html) }
      const message = await withHtmlFallback(words, (body) => {
        stillAllowed()
        return place.link.client.sendMessage({
          ...destination(next),
          ...body,
          disableWebPagePreview: true
        })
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
      const { ref } = await sendTelegramFile(host, next, file, stillAllowed)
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
  text: string | undefined,
  stillAllowed: StillAllowed
): Promise<TelegramPostResult> {
  const caption =
    text === undefined
      ? undefined
      : oneMessage(
          text,
          TELEGRAM_MAX_CAPTION_CHARS,
          "Nothing was posted: post longer words with `orca telegram post --file`. A file's text"
        )
  try {
    return await sendTelegramFile(host, place, file, stillAllowed, caption)
  } catch (error) {
    throw telegramActionFailure(error, { at: place, kind: 'post', what: file.name })
  }
}

async function sendTelegramFile(
  host: TelegramActionHost,
  place: TelegramPlace,
  file: OutboundFileItem,
  stillAllowed: StillAllowed,
  caption?: Words
) {
  const { client } = place.link
  const outcome = await sendAsPhotoOrDocument(file, ({ photo, blob }) => {
    const send = async (body?: TelegramMessageBody) => {
      stillAllowed()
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
    return caption ? withHtmlFallback(caption, send) : send()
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

/** A file's words are its caption, which Telegram edits by a method of its own. */
async function replaceWords(
  { link: { client }, chatId, messageId }: TelegramPlace & { messageId: number },
  words: Words,
  stillAllowed: StillAllowed
): Promise<void> {
  const address = { chatId, messageId }
  try {
    await withHtmlFallback(words, (body) => {
      stillAllowed()
      return client.editMessageText({ ...address, ...body, disableWebPagePreview: true })
    })
  } catch (error) {
    if (!apiFailure(error, /no text in the message to edit/i)) {
      throw error
    }
    requireLength(words, TELEGRAM_MAX_CAPTION_CHARS, "A file's text")
    await withHtmlFallback(words, ({ text: caption, parseMode }) => {
      stillAllowed()
      return client.editMessageCaption({ ...address, caption, parseMode })
    })
  }
}

export async function editTelegramMessage(
  host: TelegramActionHost,
  target: TelegramPlace,
  text: string,
  stillAllowed: StillAllowed
): Promise<TelegramRefView> {
  const place = requireOwnPost(host, target, 'edit')
  const words = oneMessage(text, TELEGRAM_MAX_MESSAGE_CHARS, 'An edited message')
  try {
    await replaceWords(place, words, stillAllowed)
  } catch (error) {
    // Editing a message to the words it already has is done, not refused.
    if (!apiFailure(error, /message is not modified/i)) {
      throw telegramActionFailure(error, { at: place, kind: 'change', what: 'the edit' })
    }
  }
  return telegramPlaceView(place)
}

export async function deleteTelegramMessage(
  host: TelegramActionHost,
  target: TelegramPlace
): Promise<TelegramRefView> {
  const place = requireOwnPost(host, target, 'delete')
  return actOnMessage(place, 'the delete', ({ client }, address) => client.deleteMessage(address))
}

export function reactInTelegram(
  target: TelegramPlace,
  emoji: string | undefined
): Promise<TelegramRefView> {
  // Telegram names its reactions without the emoji variation selector (❤, not ❤️).
  const reaction = emoji?.replaceAll('\uFE0F', '')
  return actOnMessage(target, 'the reaction', ({ client }, address) =>
    client.setMessageReaction({ ...address, emoji: reaction })
  )
}

export function pinInTelegram(target: TelegramPlace, unpin: boolean): Promise<TelegramRefView> {
  return actOnMessage(target, unpin ? 'the unpin' : 'the pin', ({ client }, address) =>
    unpin ? client.unpinChatMessage(address) : client.pinChatMessage(address)
  )
}

async function actOnMessage(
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
