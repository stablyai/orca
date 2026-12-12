// Deterministic offline fake Telegram Bot API + Managed Bots pairing server for CI tests.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type {
  TelegramBotFullInfo,
  TelegramChatMember,
  TelegramMessage,
  TelegramUpdate
} from '../telegram-api-types'
import {
  FakeTelegramPairingStore,
  parseJsonObject,
  sendJsonResponse,
  type FakeTelegramPairingHandoff,
  type FakeTelegramPairingRecord
} from './fake-telegram-pairing'
import * as fakePhotos from './fake-telegram-profile-photo'

export type { FakeTelegramPairingHandoff, FakeTelegramPairingRecord }

export type FakeTelegramFault = {
  status: number
  errorCode: number
  description: string
  retryAfterSec?: number
  migrateToChatId?: number
}

export type FakeTelegramRecordedCall = {
  token: string
  method: string
  body: Record<string, unknown>
  rawBody?: Buffer
}

type FakeBotSlot = {
  info: TelegramBotFullInfo
  webhookUrl: string
  queue: TelegramUpdate[]
  waiters: (() => void)[]
  faults: Map<string, FakeTelegramFault[]>
  files: Map<string, { path: string; bytes: Uint8Array }>
  admins: Map<number, TelegramChatMember[]>
}

export class FakeTelegramServer {
  readonly profilePhotos = fakePhotos.createFakeProfilePhotos((t) => this.bots.get(t))
  private readonly server: Server
  private readonly bots = new Map<string, FakeBotSlot>()
  private readonly pairings = new FakeTelegramPairingStore()
  private readonly calls: FakeTelegramRecordedCall[] = []
  private nextMessageId = 1000
  private nextUpdateId = 100
  private baseUrlValue = ''

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        void this.handleRequest(req, Buffer.concat(chunks), res)
      })
    })
  }

  get baseUrl(): string {
    return this.baseUrlValue
  }

  get recordedCalls(): readonly FakeTelegramRecordedCall[] {
    return this.calls
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind fake Telegram server')
    }
    this.baseUrlValue = `http://127.0.0.1:${addr.port}`
    return this.baseUrlValue
  }

  async close(): Promise<void> {
    for (const bot of this.bots.values()) {
      for (const wake of bot.waiters.splice(0)) {
        wake()
      }
    }
    this.server.closeAllConnections?.()
    await new Promise<void>((resolve, reject) =>
      this.server.close((err) => (err ? reject(err) : resolve()))
    )
  }

  registerBot(token: string, info: TelegramBotFullInfo): void {
    this.bots.set(token, {
      info,
      webhookUrl: '',
      queue: [],
      waiters: [],
      faults: new Map(),
      files: new Map(),
      admins: new Map()
    })
  }

  pushUpdate(
    token: string,
    partial: Omit<TelegramUpdate, 'update_id'> & { update_id?: number }
  ): number {
    const bot = this.bots.get(token)
    if (!bot) {
      throw new Error('Unknown bot token in FakeTelegramServer')
    }
    const updateId = partial.update_id ?? this.nextUpdateId++
    bot.queue.push({ ...partial, update_id: updateId })
    bot.waiters.splice(0).forEach((wake) => wake())
    return updateId
  }

  setWebhookUrl(token: string, url: string): void {
    const bot = this.bots.get(token)
    if (bot) {
      bot.webhookUrl = url
    }
  }
  setCanReadAllGroupMessages(token: string, enabled: boolean): void {
    const bot = this.bots.get(token)
    if (bot) {
      bot.info = { ...bot.info, can_read_all_group_messages: enabled }
    }
  }
  setChatAdministrators(token: string, chatId: number, admins: TelegramChatMember[]): void {
    this.bots.get(token)?.admins.set(chatId, admins)
  }
  addDownloadableFile(token: string, fileId: string, filePath: string, bytes: Uint8Array): void {
    this.bots.get(token)?.files.set(fileId, { path: filePath, bytes })
  }
  injectNextError(token: string, method: string, fault: FakeTelegramFault): void {
    const bot = this.bots.get(token)
    if (bot) {
      bot.faults.set(method, [...(bot.faults.get(method) ?? []), fault])
    }
  }
  completePairing(pairingId: string, handoff: FakeTelegramPairingHandoff): void {
    this.pairings.complete(pairingId, handoff)
  }
  expirePairing(pairingId: string): void {
    this.pairings.expire(pairingId)
  }
  getPairing(pairingId: string): FakeTelegramPairingRecord | undefined {
    return this.pairings.get(pairingId)
  }

  private async handleRequest(
    req: IncomingMessage,
    rawBody: Buffer,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrlValue || 'http://127.0.0.1')
    if (url.pathname === '/v1/telegram/pairings' && req.method === 'POST') {
      const body = parseJsonObject(rawBody)
      const created = this.pairings.create(
        typeof body.botName === 'string' ? body.botName : 'Scout'
      )
      return sendJsonResponse(res, 200, {
        pairingId: created.pairingId,
        suggestedUsername: created.suggestedUsername,
        deepLink: created.deepLink,
        expiresAt: created.expiresAt
      })
    }
    const pairMatch = /^\/v1\/telegram\/pairings\/([^/]+)$/.exec(url.pathname)
    if (pairMatch && req.method === 'GET') {
      const polled = this.pairings.poll(pairMatch[1]!)
      return sendJsonResponse(res, polled.statusCode, polled.body)
    }
    const fileMatch = /^\/file\/bot([^/]+)\/(.+)$/.exec(url.pathname)
    if (fileMatch) {
      const bot = this.bots.get(fileMatch[1]!)
      const found = bot
        ? [...bot.files.values()].find((entry) => entry.path === fileMatch[2])
        : undefined
      if (!found) {
        res.statusCode = 404
        res.end('not found')
        return
      }
      res.statusCode = 200
      res.end(Buffer.from(found.bytes))
      return
    }
    const apiMatch = /^\/bot([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (!apiMatch) {
      return sendJsonResponse(res, 404, { ok: false, error_code: 404, description: 'Not Found' })
    }
    const [, token, method] = apiMatch
    const bot = this.bots.get(token!)
    if (!bot) {
      return sendJsonResponse(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' })
    }
    const isMultipart = (req.headers['content-type'] ?? '').includes('multipart/form-data')
    const body = isMultipart ? {} : parseJsonObject(rawBody)
    this.calls.push({ token: token!, method: method!, body, ...(isMultipart ? { rawBody } : {}) })
    const faultQueue = bot.faults.get(method!)
    if (faultQueue && faultQueue.length > 0) {
      const fault = faultQueue.shift()!
      return sendJsonResponse(res, fault.status, {
        ok: false,
        error_code: fault.errorCode,
        description: fault.description,
        parameters: { retry_after: fault.retryAfterSec, migrate_to_chat_id: fault.migrateToChatId }
      })
    }
    const handled = await this.profilePhotos.handle(bot, method!, body, rawBody, req, res)
    await (handled ? undefined : this.dispatchBotMethod(bot, method!, body, req, res))
  }

  private async dispatchBotMethod(
    bot: FakeBotSlot,
    method: string,
    body: Record<string, unknown>,
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    if (method === 'getMe') {
      return sendJsonResponse(res, 200, { ok: true, result: bot.info })
    }
    if (method === 'setMySettings' && typeof body.can_read_all_group_messages === 'boolean') {
      bot.info = { ...bot.info, can_read_all_group_messages: body.can_read_all_group_messages }
    }
    if (method === 'getWebhookInfo') {
      return sendJsonResponse(res, 200, { ok: true, result: { url: bot.webhookUrl } })
    }
    if (method === 'deleteWebhook') {
      bot.webhookUrl = ''
      return sendJsonResponse(res, 200, { ok: true, result: true })
    }
    if (method === 'getUpdates') {
      return this.handleGetUpdates(bot, body, req, res)
    }
    if (method === 'sendMessage' || method === 'sendPhoto' || method === 'sendDocument') {
      const chatId = Number(body.chat_id ?? 0)
      const message: TelegramMessage = {
        message_id: this.nextMessageId++,
        chat: { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' },
        from: bot.info,
        date: Math.floor(Date.now() / 1000),
        ...(typeof body.text === 'string' ? { text: body.text } : {})
      }
      return sendJsonResponse(res, 200, { ok: true, result: message })
    }
    if (method === 'getFile') {
      const fileId = typeof body.file_id === 'string' ? body.file_id : ''
      const entry = bot.files.get(fileId)
      return entry
        ? sendJsonResponse(res, 200, {
            ok: true,
            result: {
              file_id: fileId,
              file_unique_id: `u_${fileId}`,
              file_size: entry.bytes.byteLength,
              file_path: entry.path
            }
          })
        : sendJsonResponse(res, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: invalid file_id'
          })
    }
    if (method === 'getChatAdministrators') {
      return sendJsonResponse(res, 200, {
        ok: true,
        result: bot.admins.get(Number(body.chat_id ?? 0)) ?? []
      })
    }
    return sendJsonResponse(res, 200, { ok: true, result: true })
  }

  private async handleGetUpdates(
    bot: FakeBotSlot,
    body: Record<string, unknown>,
    _req: IncomingMessage,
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
}
