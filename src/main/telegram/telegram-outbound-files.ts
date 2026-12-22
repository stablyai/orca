// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { openAsBlob } from 'node:fs'
import { open } from 'node:fs/promises'
import type {
  OutboundFileItem,
  OutboundFileRefusalReason,
  OutboundFileSendResult
} from '../local-connectors/outbound-files'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { TelegramApiError, redactTelegramTokenFromText } from './telegram-api-types'
import {
  TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES,
  TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES,
  TELEGRAM_UPLOAD_TIMEOUT_MS,
  type TelegramBotApiClient
} from './telegram-bot-api'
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

type OpenedFileBlob = { ok: true; blob: Blob } | { ok: false; failure: TelegramFileFailure }

async function readBoundedFileBlob(
  path: string,
  maxBytes: number,
  options?: { type: string }
): Promise<Blob | 'too_large' | null> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'r')
  } catch {
    return null
  }
  try {
    const chunks: Uint8Array[] = []
    let total = 0
    const chunk = Buffer.allocUnsafe(64 * 1024)
    for (;;) {
      const budget = Math.min(chunk.length, maxBytes + 1 - total)
      const { bytesRead } = await handle.read(chunk, 0, budget, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) return 'too_large'
      chunks.push(new Uint8Array(chunk.subarray(0, bytesRead)))
    }
    return new Blob(chunks, options)
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

async function openFileBlob(path: string, maxBytes: number, mime?: string): Promise<OpenedFileBlob> {
  const options = mime ? { type: mime } : undefined
  try {
    return { ok: true, blob: await openAsBlob(path, options) }
  } catch {
    const fallback = await readBoundedFileBlob(path, maxBytes, options)
    if (fallback === 'too_large') {
      const limit = maxBytes / (1024 * 1024)
      return {
        ok: false,
        failure: {
          failed: 'too_large',
          failedDetail: `the file exceeds Telegram's ${limit} MB limit`
        }
      }
    }
    if (fallback) return { ok: true, blob: fallback }
    return {
      ok: false,
      failure: { failed: 'rejected', failedDetail: 'the file could not be opened' }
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
      const maxBytes = photo
        ? TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES
        : TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES
      const opened = await openFileBlob(file.path, maxBytes, mime)
      if (!opened.ok) return opened.failure
      const blob = opened.blob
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
          const reopened = await openFileBlob(file.path, maxBytes, mime)
          if (!reopened.ok) return reopened.failure
          msg = await post(chatId, reopened.blob)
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
