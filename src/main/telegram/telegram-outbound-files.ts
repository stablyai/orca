// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { constants, openAsBlob } from 'node:fs'
import { access } from 'node:fs/promises'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { unwrapLocalLinks } from '#shared/markdown/unwrap-local-links'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult,
  OutboundFileWords
} from '../local-connectors/outbound-files'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { TELEGRAM_UPLOAD_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBridgeDeps } from './telegram-bridge'
import { formatTelegramAnswer, isTelegramFileRefusedError } from './telegram-bridge-delivery'
import { fitsTelegramCaption, stripTelegramHtml } from './telegram-format'

const PHOTO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const PHOTO_FALLBACK = new Set<OutboundFileRefusalReason>([
  'rejected',
  'chat_blocks_files',
  'too_large'
])

type TelegramFileFailure = {
  readonly failed: OutboundFileRefusalReason
  readonly failedDetail?: string
}

class UnreadableFileError extends Error {}
class SendStoppedError extends Error {}

async function openFile(path: string, mime: string | undefined): Promise<Blob> {
  try {
    // Bun opens lazily, so a missing file would otherwise fail mid-upload as a network error.
    await access(path, constants.R_OK)
    return await openAsBlob(path, mime ? { type: mime } : undefined)
  } catch (cause) {
    throw new UnreadableFileError(`Can't read ${path}`, { cause })
  }
}

function classify(err: unknown): OutboundFileRefusalReason {
  if (err instanceof UnreadableFileError) {
    return 'unreadable'
  }
  if (err instanceof SendStoppedError) {
    return 'unreachable'
  }
  if (isTelegramFileRefusedError(err)) {
    return 'chat_blocks_files'
  }
  if (!(err instanceof TelegramApiError) || err.kind === 'network') {
    return 'unknown_outcome'
  }
  if (err.kind === 'rate_limit') {
    return 'unreachable'
  }
  if (err.kind === 'unauthorized' || err.httpStatus === 403) {
    return 'permission'
  }
  if (err.kind === 'file_too_large' || err.httpStatus === 413) {
    return 'too_large'
  }
  return err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 408
    ? /file is too big/i.test(err.description)
      ? 'too_large'
      : 'rejected'
    : 'unknown_outcome'
}

function fileFailure(err: unknown): TelegramFileFailure {
  const failed = classify(err)
  if (!(err instanceof TelegramApiError)) {
    return { failed }
  }
  // A limit Orca itself applied carries no code, so a code marks Telegram's own answer.
  const code = err.errorCode === undefined ? '' : `${err.errorCode} `
  return { failed, failedDetail: `${code}${err.description}` }
}

type TelegramFilePlace = Pick<
  Parameters<TelegramBotApiClient['sendDocument']>[0],
  'messageThreadId' | 'replyToMessageId' | 'explicitReply'
> & { chatId: number }

/** Sends one file, an image as a photo unless Telegram refuses that. Never repeats one that may have
 *  arrived. `stopped` is asked right before every send, a second try too. */
export async function sendTelegramFile(
  client: TelegramBotApiClient,
  place: TelegramFilePlace,
  file: OutboundFileItem & { caption?: string },
  stopped: () => boolean
): Promise<{ message: TelegramMessage; place: TelegramFilePlace } | TelegramFileFailure> {
  let at = place
  let { caption } = file
  let parseMode: 'HTML' | undefined = 'HTML'
  /** After a refusal that names its own remedy, each at most once. */
  const isMended = (err: unknown): boolean => {
    if (!(err instanceof TelegramApiError)) {
      return false
    }
    if (err.kind === 'entity_parse' && caption && parseMode) {
      caption = stripTelegramHtml(caption)
      parseMode = undefined
      return true
    }
    const moved = err.migrateToChatId
    if (moved === undefined || at !== place) {
      return false
    }
    at = { ...at, chatId: moved, replyToMessageId: undefined }
    return true
  }
  const sendAs = async (photo: boolean): Promise<TelegramMessage | TelegramFileFailure> => {
    const mime = photo ? file.imageMimeType : undefined
    const post = async (): Promise<TelegramMessage> => {
      const data = await openFile(file.path, mime)
      if (stopped()) {
        throw new SendStoppedError()
      }
      const opts = {
        ...at,
        filename: file.name,
        ...(caption ? { caption, parseMode } : {}),
        timeoutMs: TELEGRAM_UPLOAD_TIMEOUT_MS
      }
      return photo
        ? client.sendPhoto({ ...opts, photo: data })
        : client.sendDocument({ ...opts, document: data })
    }
    try {
      return await post()
    } catch (err: unknown) {
      return isMended(err) ? sendAs(photo) : fileFailure(err)
    }
  }
  const asPhoto = file.isImage && (!file.imageMimeType || PHOTO_MIMES.has(file.imageMimeType))
  let sent = await sendAs(asPhoto)
  if (asPhoto && 'failed' in sent && PHOTO_FALLBACK.has(sent.failed)) {
    sent = await sendAs(false)
  }
  return 'failed' in sent ? sent : { message: sent, place: at }
}

export function telegramCaptionFor(
  deps: Pick<TelegramBridgeDeps, 'stateStore' | 'getBotForTelegramId'>,
  externalId: string,
  replyDeliveryId: string,
  text: string
): string | undefined {
  const target = parseTelegramConversationExternalId(externalId)
  if (
    !target ||
    deps.stateStore.getAnswerProgress(target.telegramBotId, `${externalId}\0${replyDeliveryId}`)
  ) {
    return undefined
  }
  const { html } = formatTelegramAnswer({
    target,
    markdown: redactPostText(unwrapLocalLinks(text)),
    botName: deps.getBotForTelegramId(target.telegramBotId)?.name ?? 'Orca'
  })
  return fitsTelegramCaption(html) ? html : undefined
}

export async function sendTelegramFiles(
  deps: Pick<TelegramBridgeDeps, 'stateStore' | 'getClient'>,
  drainReplies: (botId: string) => Promise<void>,
  externalId: string,
  files: readonly OutboundFileItem[],
  words?: OutboundFileWords
): Promise<OutboundFileSendResult> {
  const target = parseTelegramConversationExternalId(externalId)
  const client = target ? deps.getClient(target.telegramBotId) : null
  if (!target || !client) {
    return { sent: 0, failed: 'unreachable' }
  }
  await drainReplies(target.telegramBotId)
  let place: TelegramFilePlace = {
    chatId: target.chatId,
    messageThreadId: target.threadId,
    replyToMessageId: target.kind === 'chain' ? target.rootMessageId : undefined
  }

  const disconnected = () => deps.getClient(target.telegramBotId) !== client
  for (const [index, file] of files.entries()) {
    const caption = index === 0 ? words?.caption : undefined
    const sent = await sendTelegramFile(client, place, { ...file, caption }, disconnected)
    if ('failed' in sent) {
      return { sent: index, ...sent }
    }
    if (words && caption) {
      // As the outbox notes a posted answer, so it never sends these words again.
      const posted = { chunksSent: 0, posted: true }
      await deps.stateStore
        .saveAnswerProgress(target.telegramBotId, `${externalId}\0${words.id}`, posted)
        .then(() => deps.stateStore.flush())
        .catch(() => undefined)
    }
    place = sent.place
    // As with answers: the new chat numbers its messages itself.
    if (place.chatId === target.chatId) {
      await deps.stateStore
        .addMessageToThread(target.telegramBotId, externalId, sent.message.message_id)
        .catch(() => undefined)
    }
    await deps.stateStore
      .clearSilentPosts(target.telegramBotId, externalId, sent.message.message_id)
      .catch(() => undefined)
  }
  return { sent: files.length }
}
