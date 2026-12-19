// Long-polling getUpdates and multipart response helpers for FakeTelegramServer.
import type { ServerResponse } from 'node:http'
import type { TelegramBotFullInfo, TelegramMessage, TelegramUpdate } from '../telegram-api-types'
import { stripTelegramHtml, TELEGRAM_MAX_MESSAGE_CHARS } from '../telegram-format'
import { sendJsonResponse } from './fake-telegram-pairing'

export function parseMultipartFields(
  rawBody: Buffer,
  contentType: string
): Record<string, unknown> {
  const boundary = /boundary=([^\s;]+)/i.exec(contentType)?.[1]?.replace(/^"|"$/g, '')
  if (!boundary) {
    return {}
  }
  const out: Record<string, unknown> = {}
  const sep = Buffer.from(`--${boundary}`)
  let pos = rawBody.indexOf(sep)
  while (pos !== -1) {
    const start = pos + sep.length + 2
    const next = rawBody.indexOf(sep, start)
    if (next === -1) {
      break
    }
    const headerEnd = rawBody.indexOf('\r\n\r\n', start)
    if (headerEnd !== -1 && headerEnd < next) {
      const headers = rawBody.subarray(start, headerEnd).toString('utf8')
      const name = /\bname="([^"]+)"/.exec(headers)?.[1]
      const filename = /\bfilename="([^"]*)"/.exec(headers)?.[1]
      if (name) {
        if (filename !== undefined) {
          out._filename = filename
        } else {
          out[name] = rawBody.subarray(headerEnd + 4, next - 2).toString('utf8')
        }
      }
    }
    pos = next
  }
  return out
}

export function buildFakeSentMessage(
  method: 'sendMessage' | 'sendPhoto' | 'sendDocument',
  botInfo: TelegramBotFullInfo,
  msgId: number,
  body: Record<string, unknown>
): TelegramMessage {
  const chatId = Number(body.chat_id ?? 0)
  const threadId = body.message_thread_id !== undefined ? Number(body.message_thread_id) : undefined
  return {
    message_id: msgId,
    ...(threadId !== undefined && Number.isFinite(threadId) ? { message_thread_id: threadId } : {}),
    chat: { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' },
    from: botInfo,
    date: Math.floor(Date.now() / 1000),
    ...(typeof body.text === 'string' ? { text: body.text } : {}),
    ...(method === 'sendPhoto'
      ? {
          photo: [
            {
              file_id: `AgAC_fake_${msgId}`,
              file_unique_id: `AQAD_fake_${msgId}`,
              width: 640,
              height: 480
            }
          ]
        }
      : {}),
    ...(method === 'sendDocument'
      ? {
          document: {
            file_id: `BQAC_fake_${msgId}`,
            file_unique_id: `AgAD_fake_${msgId}`,
            file_name: typeof body._filename === 'string' ? body._filename : 'file'
          }
        }
      : {})
  }
}

export type FakeGetUpdatesBot = {
  webhookUrl: string
  queue: TelegramUpdate[]
  waiters: (() => void)[]
}

export function handleFakeSendMessageDraft(
  body: Record<string, unknown>,
  res: ServerResponse
): void {
  const chatId = Number(body.chat_id ?? 0)
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    return sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: sendMessageDraft is only supported in private chats'
    })
  }
  const draftId = body.draft_id
  if (typeof draftId !== 'number' || !Number.isSafeInteger(draftId) || draftId === 0) {
    return sendJsonResponse(res, 400, {
      ok: false,
      error_code: 400,
      description: 'Bad Request: draft_id must be a non-zero integer'
    })
  }
  if (typeof body.text === 'string') {
    const parsedLen =
      body.parse_mode === 'HTML' ? stripTelegramHtml(body.text).length : body.text.length
    if (parsedLen > TELEGRAM_MAX_MESSAGE_CHARS) {
      return sendJsonResponse(res, 400, {
        ok: false,
        error_code: 400,
        description: 'Bad Request: message is too long'
      })
    }
  }
  return sendJsonResponse(res, 200, { ok: true, result: true })
}

export async function handleFakeGetUpdates(
  bot: FakeGetUpdatesBot,
  body: Record<string, unknown>,
  res: ServerResponse
): Promise<void> {
  if (bot.webhookUrl) {
    return sendJsonResponse(res, 409, {
      ok: false,
      error_code: 409,
      description: "Conflict: can't use getUpdates method while webhook is active"
    })
  }
  const offset = typeof body.offset === 'number' ? body.offset : 0
  if (offset > 0) {
    bot.queue = bot.queue.filter((u) => u.update_id >= offset)
  }
  const timeoutMs = Math.min(
    2000,
    Math.max(0, (typeof body.timeout === 'number' ? body.timeout : 0) * 1000)
  )
  if (bot.queue.length === 0 && timeoutMs > 0) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, timeoutMs)
      function done() {
        clearTimeout(timer)
        res.off('close', done)
        bot.waiters = bot.waiters.filter((waiter) => waiter !== done)
        resolve()
      }
      res.on('close', done)
      bot.waiters.push(done)
    })
  }
  if (res.writableEnded || res.destroyed) {
    return
  }
  return sendJsonResponse(res, 200, { ok: true, result: bot.queue.slice(0, 100) })
}
