// Deterministic offline fake Telegram Bot API + Managed Bots pairing server for CI tests.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { TelegramBotFullInfo, TelegramChatMember, TelegramUpdate } from '../telegram-api-types'
import {
  FakeTelegramPairingStore,
  parseJsonObject,
  sendJsonResponse,
  type FakeTelegramPairingHandoff,
  type FakeTelegramPairingRecord
} from './fake-telegram-pairing'
import * as fakePhotos from './fake-telegram-profile-photo'
import {
  buildFakeSentMessage,
  handleFakeGetUpdates,
  parseMultipartFields
} from './fake-telegram-updates'

export type FakeTelegramFault = {
  status: number
  errorCode: number
  description: string
  retryAfterSec?: number
  migrateToChatId?: number
  /** Destroys the TCP socket after reading the request body to simulate a dropped connection. */
  drop?: boolean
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
  lastUpdateId?: number
  lastPoll?: { offset: number; at: number }
  faults: Map<string, FakeTelegramFault[]>
  files: Map<string, { path: string; bytes: Uint8Array }>
  admins: Map<number, TelegramChatMember[]>
  groups: Map<number, { title: string; memberIds: number[] }>
  profileText: { description: string; short_description: string }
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
      admins: new Map(),
      groups: new Map(),
      profileText: { description: '', short_description: '' }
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
    bot.lastUpdateId = updateId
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
  setGroup(token: string, chatId: number, title: string, memberIds: number[]): void {
    this.bots.get(token)?.groups.set(chatId, { title, memberIds })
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
  /** The live text of a registered bot; edit it to stand in for an owner's BotFather change. */
  profileText(token: string): FakeBotSlot['profileText'] {
    return this.bots.get(token)!.profileText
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
    const contentType = req.headers['content-type'] ?? ''
    const isMultipart = contentType.includes('multipart/form-data')
    const body = isMultipart ? parseMultipartFields(rawBody, contentType) : parseJsonObject(rawBody)
    this.calls.push({ token: token!, method: method!, body, ...(isMultipart ? { rawBody } : {}) })
    const faultQueue = bot.faults.get(method!)
    if (faultQueue && faultQueue.length > 0) {
      const fault = faultQueue.shift()!
      if (fault.drop) {
        req.socket.destroy()
        return
      }
      return sendJsonResponse(res, fault.status, {
        ok: false,
        error_code: fault.errorCode,
        description: fault.description,
        parameters: { retry_after: fault.retryAfterSec, migrate_to_chat_id: fault.migrateToChatId }
      })
    }
    const handled = await this.profilePhotos.handle(bot, method!, body, rawBody, req, res)
    await (handled ? undefined : this.dispatchBotMethod(bot, method!, body, res))
  }

  private async dispatchBotMethod(
    bot: FakeBotSlot,
    method: string,
    body: Record<string, unknown>,
    res: ServerResponse
  ): Promise<void> {
    if (method === 'getMe') {
      return sendJsonResponse(res, 200, { ok: true, result: bot.info })
    }
    if (method === 'setMySettings') {
      bot.info = {
        ...bot.info,
        ...(typeof body.can_read_all_group_messages === 'boolean'
          ? { can_read_all_group_messages: body.can_read_all_group_messages }
          : {}),
        ...(typeof body.has_topics_enabled === 'boolean'
          ? { has_topics_enabled: body.has_topics_enabled }
          : {}),
        ...(typeof body.allows_users_to_create_topics === 'boolean'
          ? { allows_users_to_create_topics: body.allows_users_to_create_topics }
          : {}),
        ...(typeof body.has_topic_sidebar === 'boolean'
          ? { has_topic_sidebar: body.has_topic_sidebar }
          : {})
      }
    }
    if (method === 'getMyDescription') {
      const { description } = bot.profileText
      return sendJsonResponse(res, 200, { ok: true, result: { description } })
    }
    if (method === 'getMyShortDescription') {
      const { short_description } = bot.profileText
      return sendJsonResponse(res, 200, { ok: true, result: { short_description } })
    }
    if (method === 'setMyDescription') {
      bot.profileText.description = String(body.description ?? '')
    }
    if (method === 'setMyShortDescription') {
      bot.profileText.short_description = String(body.short_description ?? '')
    }
    if (method === 'getWebhookInfo') {
      return sendJsonResponse(res, 200, { ok: true, result: { url: bot.webhookUrl } })
    }
    if (method === 'deleteWebhook') {
      bot.webhookUrl = ''
      return sendJsonResponse(res, 200, { ok: true, result: true })
    }
    if (method === 'getUpdates') {
      return handleFakeGetUpdates(bot, body, res)
    }
    if (
      method === 'sendMessage' ||
      method === 'sendRichMessage' ||
      method === 'sendPhoto' ||
      method === 'sendDocument'
    ) {
      const message = buildFakeSentMessage(method, bot.info, this.nextMessageId++, body)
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
    if (method === 'getChat' || method === 'getChatMember') {
      const id = Number(body.chat_id)
      const group = bot.groups.get(id)
      const there = group?.memberIds.includes(Number(body.user_id))
      const result =
        method === 'getChat'
          ? group && { id, type: 'supergroup', title: group.title, is_forum: true }
          : group && { status: there ? 'member' : 'left', user: { id: body.user_id } }
      return result
        ? sendJsonResponse(res, 200, { ok: true, result })
        : sendJsonResponse(res, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: chat not found'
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
}
