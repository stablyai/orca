// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { openAsBlob } from 'node:fs'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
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
    const asPhoto = file.isImage && (!file.imageMimeType || PHOTO_MIMES.has(file.imageMimeType))
    const sendAs = async (photo: boolean): Promise<OutboundFileRefusalReason | null> => {
      const mime = photo ? file.imageMimeType : undefined
      const blob = await openAsBlob(file.path, mime ? { type: mime } : undefined).catch(() => null)
      if (!blob) {
        return 'rejected'
      }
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
      try {
        const msg = await post(chatId, blob, replyToMessageId).catch(async (err: unknown) => {
          const moved = err instanceof TelegramApiError ? err.migrateToChatId : undefined
          if (moved === undefined || moved === chatId) {
            throw err
          }
          chatId = moved
          replyToMessageId = undefined
          return post(chatId, await openAsBlob(file.path, mime ? { type: mime } : undefined))
        })
        await deps.stateStore
          .addMessageToThread(target.telegramBotId, externalId, msg.message_id)
          .catch(() => undefined)
        return null
      } catch (err: unknown) {
        return classify(err)
      }
    }
    let reason = await sendAs(asPhoto)
    if (asPhoto && reason && PHOTO_FALLBACK.has(reason)) {
      reason = await sendAs(false)
    }
    if (reason) {
      return { sent: index, failed: reason }
    }
  }
  return { sent: files.length }
}
