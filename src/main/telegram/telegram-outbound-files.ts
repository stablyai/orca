// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { TelegramApiError, redactTelegramTokenFromText } from './telegram-api-types'
import { TELEGRAM_UPLOAD_TIMEOUT_MS, type TelegramBotApiClient } from './telegram-bot-api'
import { isTelegramFileRefusedError } from './telegram-bridge-delivery'
import type { TelegramStateStore } from './telegram-state-store'

const PHOTO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const PHOTO_FALLBACK = new Set<OutboundFileRefusalReason>([
  'rejected',
  'chat_blocks_files',
  'too_large'
])

type TelegramFileFailure = {
  failed: OutboundFileRefusalReason
  failedDetail?: string
}

function failureDetail(err: TelegramApiError): string | undefined {
  const detail = redactTelegramTokenFromText(err.description)
    .replace(/^Bad Request:\s*/i, '')
    .trim()
  return detail || undefined
}

function classify(err: unknown): TelegramFileFailure {
  if (isTelegramFileRefusedError(err)) {
    return { failed: 'chat_blocks_files' }
  }
  if (!(err instanceof TelegramApiError) || err.kind === 'network') {
    return { failed: 'unknown_outcome' }
  }
  if (err.kind === 'rate_limit') {
    return { failed: 'unreachable' }
  }
  if (err.kind === 'unauthorized' || err.httpStatus === 403) {
    return { failed: 'permission' }
  }
  const detail = failureDetail(err)
  if (err.kind === 'file_too_large' || err.httpStatus === 413) {
    return { failed: 'too_large', ...(detail ? { failedDetail: detail } : {}) }
  }
  return err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 408
    ? {
        failed: /file is too big/i.test(err.description) ? 'too_large' : 'rejected',
        ...(detail ? { failedDetail: detail } : {})
      }
    : { failed: 'unknown_outcome' }
}

async function openFileBlob(path: string, mime?: string): Promise<Blob | null> {
  const options = mime ? { type: mime } : undefined
  try {
    return await openAsBlob(path, options)
  } catch {
    try {
      return new Blob([await readFile(path)], options)
    } catch {
      return null
    }
  }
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
    const sendAs = async (photo: boolean): Promise<TelegramFileFailure | null> => {
      const mime = photo ? file.imageMimeType : undefined
      const blob = await openFileBlob(file.path, mime)
      if (!blob) {
        return { failed: 'rejected', failedDetail: 'the file could not be opened' }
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
        let msg: Awaited<ReturnType<typeof post>>
        try {
          msg = await post(chatId, blob, replyToMessageId)
        } catch (err: unknown) {
          const moved = err instanceof TelegramApiError ? err.migrateToChatId : undefined
          if (moved === undefined || moved === chatId) {
            throw err
          }
          chatId = moved
          replyToMessageId = undefined
          const reopened = await openFileBlob(file.path, mime)
          if (!reopened) {
            return { failed: 'rejected', failedDetail: 'the file could not be opened' }
          }
          msg = await post(chatId, reopened)
        }
        await deps.stateStore
          .addMessageToThread(target.telegramBotId, externalId, msg.message_id)
          .catch(() => undefined)
        return null
      } catch (err: unknown) {
        return classify(err)
      }
    }
    let outcome = await sendAs(asPhoto)
    if (asPhoto && outcome && PHOTO_FALLBACK.has(outcome.failed)) {
      outcome = await sendAs(false)
    }
    if (outcome) {
      return { sent: index, ...outcome }
    }
  }
  return { sent: files.length }
}
