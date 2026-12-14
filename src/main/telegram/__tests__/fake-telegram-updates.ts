// Long-polling getUpdates handler for FakeTelegramServer.
import type { ServerResponse } from 'node:http'
import type { TelegramUpdate } from '../telegram-api-types'
import { sendJsonResponse } from './fake-telegram-pairing'

export type FakeGetUpdatesBot = {
  webhookUrl: string
  queue: TelegramUpdate[]
  waiters: (() => void)[]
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
