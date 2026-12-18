// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { openAsBlob } from 'node:fs'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { TelegramApiError, type TelegramMessage } from './telegram-api-types'
import { TELEGRAM_UPLOAD_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'
import { isTelegramFileRefusedError } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

const PHOTO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const PHOTO_FALLBACK = new Set<OutboundFileRefusalReason>([
  'rejected',
  'chat_blocks_files',
  'too_large'
])

function classify(err: unknown): OutboundFileRefusalReason {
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

export type TelegramUpload = { photo: boolean; blob: Blob; reopen: () => Promise<Blob> }
export type TelegramFileOutcome =
  | { message: TelegramMessage }
  | { reason: OutboundFileRefusalReason; error: unknown }

/** One file through `send`: an image as a photo, then as a document when Telegram refuses the photo. */
export async function sendAsPhotoOrDocument(
  file: OutboundFileItem,
  send: (upload: TelegramUpload) => Promise<TelegramMessage>
): Promise<TelegramFileOutcome> {
  const sendAs = async (photo: boolean): Promise<TelegramFileOutcome> => {
    const mime = photo ? file.imageMimeType : undefined
    const reopen = () => openAsBlob(file.path, mime ? { type: mime } : undefined)
    const blob = await reopen().catch(() => null)
    if (!blob) {
      return { reason: 'rejected', error: null }
    }
    try {
      return { message: await send({ photo, blob, reopen }) }
    } catch (error: unknown) {
      return { reason: classify(error), error }
    }
  }
  const asPhoto = file.isImage && (!file.imageMimeType || PHOTO_MIMES.has(file.imageMimeType))
  const outcome = await sendAs(asPhoto)
  return asPhoto && 'reason' in outcome && PHOTO_FALLBACK.has(outcome.reason)
    ? sendAs(false)
    : outcome
}

export async function sendTelegramFiles(
  deps: { stateStore: TelegramStateStore; getClient: (id: string) => TelegramBotApiClient | null },
  drainReplies: (botId: string) => Promise<void>,
  externalId: string,
  files: readonly OutboundFileItem[]
): Promise<OutboundFileSendResult> {
  const target = parseTelegramConversationExternalId(externalId)
  const client = target ? deps.getClient(target.telegramBotId) : null
  if (!target || !client) {
    return { sent: 0, failed: 'unreachable' }
  }
  await drainReplies(target.telegramBotId)
  const messageThreadId = target.kind === 'topic' ? target.threadId : undefined
  let chatId = target.chatId
  let replyToMessageId = target.kind === 'chain' ? target.rootMessageId : undefined

  for (const [index, file] of files.entries()) {
    if (deps.getClient(target.telegramBotId) !== client) {
      return { sent: index, failed: 'unreachable' }
    }
    const outcome = await sendAsPhotoOrDocument(file, ({ photo, blob, reopen }) => {
      const post = (id: number, data: Blob, reply?: number) => {
        const opts = {
          chatId: id,
          filename: file.name,
          messageThreadId,
          replyToMessageId: reply,
          timeoutMs: TELEGRAM_UPLOAD_TIMEOUT_MS
        }
        return photo
          ? client.sendPhoto({ ...opts, photo: data })
          : client.sendDocument({ ...opts, document: data })
      }
      return post(chatId, blob, replyToMessageId).catch(async (err: unknown) => {
        const moved = err instanceof TelegramApiError ? err.migrateToChatId : undefined
        if (moved === undefined || moved === chatId) {
          throw err
        }
        chatId = moved
        replyToMessageId = undefined
        return post(chatId, await reopen())
      })
    })
    if ('reason' in outcome) {
      return { sent: index, failed: outcome.reason }
    }
    await deps.stateStore
      .addMessageToThread(target.telegramBotId, externalId, outcome.message.message_id)
      .catch(() => undefined)
  }
  return { sent: files.length }
}
