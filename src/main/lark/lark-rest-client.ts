// Typed Feishu/Lark Open API client built on plain fetch transport.
import { randomUUID } from 'node:crypto'
import type { LarkRegion } from '../../shared/connector-bot-lark-contract'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkTransientError,
  LarkApiError,
  LarkHttpTransport,
  type LarkApiErrorRecord,
  type LarkRawRecord,
  type LarkRestClientOptions
} from './lark-http-transport'
import {
  mapLarkPageItems,
  parseLarkChatActorsPage,
  parseLarkMessageResult,
  type LarkChatActor,
  type LarkMessageResult,
  type LarkPageResult
} from './lark-http-response'
import { probeLarkAccess, type LarkAccessProbeResult } from './lark-probe-error'
import { decodeLarkMentions, type LarkMessageMention } from './lark-ws-events'

export {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  LarkApiError
} from './lark-http-transport'
export type { LarkApiErrorRecord, LarkRestClientOptions } from './lark-http-transport'
export type { LarkChatActor, LarkMessageResult } from './lark-http-response'
export type { LarkAccessProbeResult } from './lark-probe-error'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }
export type LarkChatSummary = { chatId: string; name: string; avatar?: string }
export type LarkChatMember = { openId: string; name: string }

export type LarkListedMessage = {
  messageId: string
  rootId?: string
  parentId?: string
  threadId?: string
  chatId?: string
  msgType: string
  createTime?: string
  deleted?: boolean
  senderId?: string
  senderType?: string
  bodyContent?: string
  mentions?: LarkMessageMention[]
}

type OutboundMsgType = 'text' | 'interactive' | 'file' | 'image' | 'post'
type PageResult<T> = LarkPageResult<T>

export const LARK_DELETE_REACTION_TIMEOUT_MS = 5_000

const enc = encodeURIComponent
const toBlob = (b: Buffer | Blob): Blob => (b instanceof Blob ? b : new Blob([new Uint8Array(b)]))
const toContent = (c: string | LarkRawRecord): string =>
  typeof c === 'string' ? c : JSON.stringify(c)
const pageQuery = (base: Record<string, string>, pageToken?: string): string =>
  new URLSearchParams({ ...base, ...(pageToken ? { page_token: pageToken } : {}) }).toString()

export class LarkRestClient {
  private readonly transport: LarkHttpTransport

  constructor(options: LarkRestClientOptions) {
    this.transport = new LarkHttpTransport(options)
  }

  get appId(): string {
    return this.transport.appId
  }
  get region(): LarkRegion {
    return this.transport.region
  }
  get baseUrl(): string {
    return this.transport.baseUrl
  }
  lastErrors(): LarkApiErrorRecord[] {
    return this.transport.lastErrors()
  }
  getTenantAccessToken(forceRefresh = false): Promise<string> {
    return this.transport.getTenantAccessToken(forceRefresh)
  }
  authedGet(path: string): Promise<LarkRawRecord> {
    return this.transport.authedJson('GET', path)
  }

  async getBotInfo(): Promise<LarkBotInfo> {
    const raw = await this.transport.authedJson('GET', '/open-apis/bot/v3/info')
    const bot = asLarkRecord(raw.bot) ?? asLarkRecord(asLarkRecord(raw.data)?.bot) ?? raw
    return {
      openId: asLarkString(bot.open_id) ?? '',
      appName: asLarkString(bot.app_name) ?? '',
      activateStatus: asLarkNumber(bot.activate_status) ?? 0
    }
  }

  async sendMessage(input: {
    receiveIdType: 'chat_id' | 'open_id'
    receiveId: string
    msgType: OutboundMsgType
    content: string | LarkRawRecord
    uuid?: string
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages?receive_id_type=${enc(input.receiveIdType)}`
    const body = {
      receive_id: input.receiveId,
      msg_type: input.msgType,
      content: toContent(input.content),
      uuid: input.uuid ?? randomUUID()
    }
    return parseLarkMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body)).data)
    )
  }

  async replyMessage(input: {
    messageId: string
    msgType: OutboundMsgType
    content: string | LarkRawRecord
    replyInThread?: boolean
    uuid?: string
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages/${enc(input.messageId)}/reply`
    const body = {
      msg_type: input.msgType,
      content: toContent(input.content),
      ...(input.replyInThread ? { reply_in_thread: true } : {}),
      uuid: input.uuid ?? randomUUID()
    }
    return parseLarkMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body)).data)
    )
  }

  async patchCardMessage(messageId: string, card: string | LarkRawRecord): Promise<void> {
    await this.transport.authedJson('PATCH', `/open-apis/im/v1/messages/${enc(messageId)}`, {
      content: toContent(card)
    })
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.transport.authedJson('DELETE', `/open-apis/im/v1/messages/${enc(messageId)}`)
  }

  async listMessages(input: {
    containerId: string
    containerIdType?: 'chat' | 'thread'
    sortType?: 'ByCreateTimeAsc' | 'ByCreateTimeDesc'
    pageSize?: number
    pageToken?: string
    maxRateLimitRetries?: number
  }): Promise<PageResult<LarkListedMessage>> {
    const q = pageQuery(
      {
        container_id_type: input.containerIdType ?? 'chat',
        container_id: input.containerId,
        ...(input.sortType ? { sort_type: input.sortType } : {}),
        page_size: String(input.pageSize ?? 20)
      },
      input.pageToken
    )
    const path = `/open-apis/im/v1/messages?${q}`
    const res = await this.transport.authedJson('GET', path, undefined, input)
    return mapLarkPageItems(asLarkRecord(res.data), (rec) => {
      const messageId = asLarkString(rec.message_id)
      if (!messageId) {
        return null
      }
      const sender = asLarkRecord(rec.sender)
      const mentions = decodeLarkMentions(rec.mentions)
      return {
        messageId,
        rootId: asLarkString(rec.root_id),
        parentId: asLarkString(rec.parent_id),
        threadId: asLarkString(rec.thread_id),
        chatId: asLarkString(rec.chat_id),
        msgType: asLarkString(rec.msg_type) ?? 'text',
        createTime: asLarkString(rec.create_time),
        ...(rec.deleted === true ? { deleted: true } : {}),
        senderId: asLarkString(sender?.id),
        senderType: asLarkString(sender?.sender_type),
        bodyContent: asLarkString(asLarkRecord(rec.body)?.content),
        ...(mentions.length > 0 ? { mentions } : {})
      }
    })
  }

  async addReaction(messageId: string, emojiType: string): Promise<{ reactionId: string }> {
    const path = `/open-apis/im/v1/messages/${enc(messageId)}/reactions`
    const res = await this.transport.authedJson('POST', path, {
      reaction_type: { emoji_type: emojiType }
    })
    return { reactionId: asLarkString(asLarkRecord(res.data)?.reaction_id) ?? '' }
  }

  async deleteReaction(messageId: string, reactionId: string): Promise<void> {
    const path = `/open-apis/im/v1/messages/${enc(messageId)}/reactions/${enc(reactionId)}`
    await this.transport.authedJson('DELETE', path, undefined, {
      maxRateLimitRetries: 0,
      timeoutMs: LARK_DELETE_REACTION_TIMEOUT_MS
    })
  }

  async uploadFile(input: {
    fileName: string
    fileType: 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'
    bytes: Buffer | Blob
  }): Promise<{ fileKey: string }> {
    const form = new FormData()
    form.set('file_type', input.fileType)
    form.set('file_name', input.fileName)
    form.set('file', toBlob(input.bytes), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/files', form)
    return { fileKey: asLarkString(asLarkRecord(res.data)?.file_key) ?? '' }
  }

  async uploadImage(input: {
    fileName: string
    bytes: Buffer | Blob
  }): Promise<{ imageKey: string }> {
    const form = new FormData()
    form.set('image_type', 'message')
    form.set('image', toBlob(input.bytes), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/images', form)
    return { imageKey: asLarkString(asLarkRecord(res.data)?.image_key) ?? '' }
  }

  downloadMessageResource(input: {
    messageId: string
    fileKey: string
    type: 'image' | 'file'
    maxBytes: number
    signal?: AbortSignal
  }): Promise<{ bytes: Buffer; contentType?: string }> {
    return this.transport.authedBinary(
      `/open-apis/im/v1/messages/${enc(input.messageId)}/resources/${enc(input.fileKey)}?type=${enc(input.type)}`,
      { maxBytes: input.maxBytes, signal: input.signal }
    )
  }

  async getChat(chatId: string): Promise<LarkChatSummary | null> {
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/chats/${enc(chatId)}`)
    const data = asLarkRecord(res.data)
    const name = asLarkString(data?.name)?.trim()
    return name ? { chatId, name, avatar: asLarkString(data?.avatar) } : null
  }

  async listChats(
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<PageResult<LarkChatSummary>> {
    const q = pageQuery({ page_size: String(options.pageSize ?? 50) }, options.pageToken)
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/chats?${q}`)
    return mapLarkPageItems(asLarkRecord(res.data), (rec) => {
      const chatId = asLarkString(rec.chat_id)
      return chatId
        ? { chatId, name: asLarkString(rec.name) ?? chatId, avatar: asLarkString(rec.avatar) }
        : null
    })
  }

  private memberPageQuery(options: { pageSize?: number; pageToken?: string }): string {
    return pageQuery(
      { member_id_type: 'open_id', page_size: String(options.pageSize ?? 100) },
      options.pageToken
    )
  }

  async listChatMembers(
    chatId: string,
    options: { pageSize?: number; pageToken?: string; maxRateLimitRetries?: number } = {}
  ): Promise<PageResult<LarkChatMember>> {
    const path = `/open-apis/im/v1/chats/${enc(chatId)}/members?${this.memberPageQuery(options)}`
    const res = await this.transport.authedJson('GET', path, undefined, options)
    return mapLarkPageItems(asLarkRecord(res.data), (rec) => {
      const openId = asLarkString(rec.member_id)
      return openId ? { openId, name: asLarkString(rec.name) ?? openId } : null
    })
  }

  async listChatMembersWithBots(
    chatId: string,
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<PageResult<LarkChatActor> & { truncated?: boolean }> {
    const path = `/open-apis/im/v1/chats/${enc(chatId)}/members/list?${this.memberPageQuery(options)}`
    try {
      const res = await this.transport.authedJson('GET', path)
      return parseLarkChatActorsPage(asLarkRecord(res.data))
    } catch (error) {
      const fallback =
        error instanceof LarkApiError && !isLarkAuthError(error) && !isLarkTransientError(error)
      if (!fallback) {
        throw error
      }
      const page = await this.listChatMembers(chatId, options)
      return { ...page, items: page.items.map((m) => ({ ...m, isBot: false })) }
    }
  }

  async getApplicationCreator(
    appId: string = this.appId
  ): Promise<{ creatorId?: string; appName?: string } | null> {
    try {
      const path = `/open-apis/application/v6/applications/${enc(appId)}?lang=en_us`
      const res = await this.transport.authedJson('GET', path)
      const app = asLarkRecord(asLarkRecord(res.data)?.app)
      return app
        ? { creatorId: asLarkString(app.creator_id), appName: asLarkString(app.app_name) }
        : null
    } catch {
      return null
    }
  }

  probeAccess(): Promise<LarkAccessProbeResult> {
    return probeLarkAccess(this)
  }
}
