// Telegram outbound file delivery: drains queued words, streams via openAsBlob, and sends photos or documents.
import { constants, openAsBlob } from 'node:fs'
import { access } from 'node:fs/promises'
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

type TelegramFileFailure = {
  readonly failed: OutboundFileRefusalReason
  readonly failedDetail?: string
}

class UnreadableFileError extends Error {}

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
  const messageThreadId = target.threadId
  let chatId = target.chatId
  let replyToMessageId = target.kind === 'chain' ? target.rootMessageId : undefined

  for (const [index, file] of files.entries()) {
    if (deps.getClient(target.telegramBotId) !== client) {
      return { sent: index, failed: 'unreachable' }
    }
    const asPhoto = file.isImage && (!file.imageMimeType || PHOTO_MIMES.has(file.imageMimeType))
    const sendAs = async (photo: boolean): Promise<TelegramFileFailure | null> => {
      const mime = photo ? file.imageMimeType : undefined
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
        const blob = await openFile(file.path, mime)
        const msg = await post(chatId, blob, replyToMessageId).catch(async (err: unknown) => {
          const moved = err instanceof TelegramApiError ? err.migrateToChatId : undefined
          if (moved === undefined || moved === chatId) {
            throw err
          }
          chatId = moved
          replyToMessageId = undefined
          return post(chatId, await openFile(file.path, mime))
        })
        // As with answers: the new chat numbers its messages itself.
        if (chatId === target.chatId) {
          await deps.stateStore
            .addMessageToThread(target.telegramBotId, externalId, msg.message_id)
            .catch(() => undefined)
        }
        await deps.stateStore
          .clearSilentPosts(target.telegramBotId, externalId, msg.message_id)
          .catch(() => undefined)
        return null
      } catch (err: unknown) {
        return fileFailure(err)
      }
    }
    let failure = await sendAs(asPhoto)
    if (asPhoto && failure && PHOTO_FALLBACK.has(failure.failed)) {
      failure = await sendAs(false)
    }
    if (failure) {
      return { sent: index, ...failure }
    }
  }
  return { sent: files.length }
}
