// Typed Feishu/Lark Open API client built on plain fetch transport.
import { randomUUID } from 'node:crypto'
import type { LarkGroupMsgStatus, LarkRegion } from '../../shared/connector-bot-lark-contract'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  LarkHttpTransport,
  type LarkApiErrorRecord,
  type LarkRawRecord,
  type LarkRestClientOptions
} from './lark-http-transport'
import { probeLarkAccess } from './lark-probe-error'

export {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  LarkApiError
} from './lark-http-transport'
export type { LarkApiErrorRecord, LarkRestClientOptions } from './lark-http-transport'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }
export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
}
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
  senderId?: string
  senderType?: string
  bodyContent?: string
}
export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'pending_enable' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  appEnabled?: boolean
  errorCode?: number | null
}

type OutboundMsgType = 'text' | 'interactive' | 'file' | 'image' | 'post'
type PageResult<T> = { items: T[]; hasMore: boolean; pageToken?: string }

const enc = encodeURIComponent
const toContent = (c: string | LarkRawRecord): string =>
  typeof c === 'string' ? c : JSON.stringify(c)
const pageQuery = (base: Record<string, string>, pageToken?: string): string =>
  new URLSearchParams({ ...base, ...(pageToken ? { page_token: pageToken } : {}) }).toString()

function firstDisplayName(id: string, ...values: unknown[]): string | undefined {
  return values.map((value) => asLarkString(value)?.trim()).find((name) => name && name !== id)
}

function parseMessageResult(data: LarkRawRecord | null): LarkMessageResult {
  return {
    messageId: asLarkString(data?.message_id) ?? '',
    threadId: asLarkString(data?.thread_id),
    rootId: asLarkString(data?.root_id),
    chatId: asLarkString(data?.chat_id)
  }
}

function mapPageItems<T>(
  data: LarkRawRecord | null,
  mapItem: (rec: LarkRawRecord) => T | null
): PageResult<T> {
  const items: T[] = []
  for (const raw of Array.isArray(data?.items) ? data.items : []) {
    const rec = asLarkRecord(raw)
    const mapped = rec ? mapItem(rec) : null
    if (mapped) {
      items.push(mapped)
    }
  }
  return { items, hasMore: data?.has_more === true, pageToken: asLarkString(data?.page_token) }
}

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
    return parseMessageResult(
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
    return parseMessageResult(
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
    pageSize?: number
    pageToken?: string
  }): Promise<PageResult<LarkListedMessage>> {
    const q = pageQuery(
      {
        container_id_type: input.containerIdType ?? 'chat',
        container_id: input.containerId,
        page_size: String(input.pageSize ?? 20)
      },
      input.pageToken
    )
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/messages?${q}`)
    return mapPageItems(asLarkRecord(res.data), (rec) => {
      const messageId = asLarkString(rec.message_id)
      const sender = asLarkRecord(rec.sender)
      return messageId
        ? {
            messageId,
            rootId: asLarkString(rec.root_id),
            parentId: asLarkString(rec.parent_id),
            threadId: asLarkString(rec.thread_id),
            chatId: asLarkString(rec.chat_id),
            msgType: asLarkString(rec.msg_type) ?? 'text',
            createTime: asLarkString(rec.create_time),
            senderId: asLarkString(sender?.id),
            senderType: asLarkString(sender?.sender_type),
            bodyContent: asLarkString(asLarkRecord(rec.body)?.content)
          }
        : null
    })
  }

  async addReaction(messageId: string, emojiType: string): Promise<{ reactionId: string }> {
    const res = await this.transport.authedJson(
      'POST',
      `/open-apis/im/v1/messages/${enc(messageId)}/reactions`,
      {
        reaction_type: { emoji_type: emojiType }
      }
    )
    return { reactionId: asLarkString(asLarkRecord(res.data)?.reaction_id) ?? '' }
  }

  async deleteReaction(messageId: string, reactionId: string): Promise<void> {
    await this.transport.authedJson(
      'DELETE',
      `/open-apis/im/v1/messages/${enc(messageId)}/reactions/${enc(reactionId)}`
    )
  }

  async uploadFile(input: {
    fileName: string
    fileType: 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'
    bytes: Buffer
  }): Promise<{ fileKey: string }> {
    const form = new FormData()
    form.set('file_type', input.fileType)
    form.set('file_name', input.fileName)
    form.set('file', new Blob([new Uint8Array(input.bytes)]), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/files', form)
    return { fileKey: asLarkString(asLarkRecord(res.data)?.file_key) ?? '' }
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

  async listChats(
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<PageResult<LarkChatSummary>> {
    const q = pageQuery({ page_size: String(options.pageSize ?? 50) }, options.pageToken)
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/chats?${q}`)
    return mapPageItems(asLarkRecord(res.data), (rec) => {
      const chatId = asLarkString(rec.chat_id)
      return chatId
        ? { chatId, name: asLarkString(rec.name) ?? chatId, avatar: asLarkString(rec.avatar) }
        : null
    })
  }

  async listChatMembers(
    chatId: string,
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<PageResult<LarkChatMember>> {
    const q = pageQuery(
      { member_id_type: 'open_id', page_size: String(options.pageSize ?? 100) },
      options.pageToken
    )
    const path = `/open-apis/im/v1/chats/${enc(chatId)}/members?${q}`
    const res = await this.transport.authedJson('GET', path)
    return mapPageItems(asLarkRecord(res.data), (rec) => {
      const openId = asLarkString(rec.member_id)
      return openId ? { openId, name: asLarkString(rec.name) ?? openId } : null
    })
  }

  async getChatName(chatId: string, language: 'zh_cn' | 'en_us'): Promise<string | undefined> {
    const response = await this.transport.authedJson('GET', `/open-apis/im/v1/chats/${enc(chatId)}`)
    const data = asLarkRecord(response.data)
    const names = asLarkRecord(data?.i18n_names)
    return firstDisplayName(chatId, names?.[language], data?.name)
  }

  async getMessageSenderName(messageId: string, openId: string): Promise<string | undefined> {
    const response = await this.transport.authedJson(
      'GET',
      `/open-apis/im/v1/messages/${enc(messageId)}?user_id_type=open_id&with_sender_name=true`
    )
    return mapPageItems(asLarkRecord(response.data), (item) => {
      const sender = asLarkRecord(item.sender)
      if (sender?.id !== openId) {
        return null
      }
      const names = asLarkRecord(sender.sender_i18n_names)
      return (
        firstDisplayName(openId, names?.en_us, sender.sender_name, names?.zh_cn, names?.ja_jp) ??
        null
      )
    }).items[0]
  }

  async getApplicationCreator(
    appId: string = this.appId
  ): Promise<{ creatorId?: string; appName?: string } | null> {
    try {
      const path = `/open-apis/application/v6/applications/${enc(appId)}?lang=en_us`
      const app = asLarkRecord(
        asLarkRecord((await this.transport.authedJson('GET', path)).data)?.app
      )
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
