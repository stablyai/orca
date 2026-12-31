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
import { fitsTelegramCaption } from './telegram-format'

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
  const sendAs = async (photo: boolean): Promise<TelegramMessage | TelegramFileFailure> => {
    const mime = photo ? file.imageMimeType : undefined
    const post = async (data: Blob) => {
      if (stopped()) {
        throw new SendStoppedError()
      }
      const opts = {
        ...at,
        filename: file.name,
        ...(file.caption ? { caption: file.caption, parseMode: 'HTML' as const } : {}),
        timeoutMs: TELEGRAM_UPLOAD_TIMEOUT_MS
      }
      return photo
        ? client.sendPhoto({ ...opts, photo: data })
        : client.sendDocument({ ...opts, document: data })
    }
    try {
      return await post(await openFile(file.path, mime)).catch(async (err: unknown) => {
        const moved = err instanceof TelegramApiError ? err.migrateToChatId : undefined
        if (moved === undefined || moved === at.chatId) {
          throw err
        }
        at = { ...at, chatId: moved, replyToMessageId: undefined }
        return post(await openFile(file.path, mime))
      })
    } catch (err: unknown) {
      return fileFailure(err)
    }
  }
  const asPhoto = file.isImage && (!file.imageMimeType || PHOTO_MIMES.has(file.imageMimeType))
  let sent = await sendAs(asPhoto)
  if (asPhoto && 'failed' in sent && PHOTO_FALLBACK.has(sent.failed)) {
    sent = await sendAs(false)
  }
  return 'failed' in sent ? sent : { message: sent, place: at }
}

export async function sendTelegramFiles(
  deps: Pick<TelegramBridgeDeps, 'stateStore' | 'getClient' | 'getBotForTelegramId'>,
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
  const html =
    words &&
    formatTelegramAnswer({
      target,
      markdown: redactPostText(unwrapLocalLinks(words.text)),
      botName: deps.getBotForTelegramId(target.telegramBotId)?.name ?? 'Orca'
    }).html
  const caption = html && fitsTelegramCaption(html) ? html : undefined
  let place: TelegramFilePlace = {
    chatId: target.chatId,
    messageThreadId: target.threadId,
    replyToMessageId: target.kind === 'chain' ? target.rootMessageId : undefined
  }

  const disconnected = () => deps.getClient(target.telegramBotId) !== client
  for (const [index, file] of files.entries()) {
    const withText = index === 0 && caption !== undefined
    const item = withText ? { ...file, caption } : file
    const sent = await sendTelegramFile(client, place, item, disconnected)
    const isRefused = 'failed' in sent && sent.failed !== 'unknown_outcome'
    if (words && withText && !isRefused) {
      // As the outbox notes a posted answer, so it never sends these words again.
      const posted = { chunksSent: 0, posted: true }
      await deps.stateStore
        .saveAnswerProgress(target.telegramBotId, `${externalId}\0${words.id}`, posted)
        .then(() => deps.stateStore.flush())
        .catch(() => undefined)
    }
    if ('failed' in sent) {
      return {
        sent: index,
        ...sent,
        ...(withText && !isRefused ? { withText } : {}),
        ...(caption && index > 0 ? { textArrived: true } : {})
      }
    }
    place = sent.place
    // As with answers: the new chat numbers its messages itself.
    if (place.chatId === target.chatId) {
      await deps.stateStore
        .addMessageToThread(target.telegramBotId, externalId, sent.message.message_id)
        .catch(() => undefined)
    }
  }
  return { sent: files.length }
}
