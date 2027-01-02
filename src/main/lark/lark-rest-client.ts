// Typed Feishu/Lark Open API client built on plain fetch transport.
import type { LarkGroupMsgStatus, LarkRegion } from '#shared/connector-bot-lark-contract'
import { larkIdempotencyUuid } from './lark-message-text'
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
import { decodeListedLarkMessage, type LarkListedMessage } from './lark-ws-events'

export type { LarkListedMessage } from './lark-ws-events'

export { LarkApiError } from './lark-http-transport'
export type { LarkApiErrorRecord } from './lark-http-transport'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }
export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
  createTime?: string
}
export type LarkChatSummary = { chatId: string; name: string; avatar?: string }
export type LarkChatMember = { openId: string; name: string }
export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'pending_enable' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  appEnabled?: boolean
  canSendReplies?: boolean
  errorCode?: number | null
}

type OutboundMsgType = 'text' | 'interactive' | 'file' | 'image' | 'post'
type PageResult<T> = { items: T[]; hasMore: boolean; pageToken?: string }

export const LARK_DELETE_REACTION_TIMEOUT_MS = 5_000

const enc = encodeURIComponent
const toBlob = (b: Buffer | Blob): Blob => (b instanceof Blob ? b : new Blob([new Uint8Array(b)]))
const toContent = (c: string | LarkRawRecord): string =>
  typeof c === 'string' ? c : JSON.stringify(c)
const pageQuery = (base: Record<string, string>, pageToken?: string): string =>
  new URLSearchParams({ ...base, ...(pageToken ? { page_token: pageToken } : {}) }).toString()

const parseMessageResult = (data: LarkRawRecord | null): LarkMessageResult => ({
  messageId: asLarkString(data?.message_id) ?? '',
  threadId: asLarkString(data?.thread_id),
  rootId: asLarkString(data?.root_id),
  chatId: asLarkString(data?.chat_id),
  createTime: asLarkString(data?.create_time)
})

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

const isWholeChatPage = (data: LarkRawRecord | null): boolean =>
  Array.isArray(data?.items) &&
  data.items.every((item) => asLarkString(asLarkRecord(item)?.chat_id)) &&
  (data.has_more === false || (data.has_more === true && Boolean(asLarkString(data.page_token))))

export class LarkRestClient {
  private readonly transport: LarkHttpTransport

  constructor(options: LarkRestClientOptions) {
    this.transport = new LarkHttpTransport(options)
  }

  get appId(): string {
    return this.transport.appId
  }
  localAppId = (appId: string): string => this.transport.localAppId(appId)
  get region(): LarkRegion {
    return this.transport.region
  }
  get baseUrl(): string {
    return this.transport.baseUrl
  }
  lastErrors(): LarkApiErrorRecord[] {
    return this.transport.lastErrors()
  }
  quotaPause = () => this.transport.quotaPause()
  getTenantAccessToken(forceRefresh = false): Promise<string> {
    return this.transport.getTenantAccessToken(forceRefresh)
  }
  authedGet(path: string, options?: { maxRateLimitRetries?: number }): Promise<LarkRawRecord> {
    return this.transport.authedJson('GET', path, undefined, options)
  }
  authedPost = (
    path: string,
    body: unknown,
    options?: { maxRateLimitRetries?: number; timeoutMs?: number }
  ) => this.transport.authedJson('POST', path, body, options)
  authedPut = (path: string, body: unknown) => this.transport.authedJson('PUT', path, body)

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
    assertCurrent?: () => void
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages?receive_id_type=${enc(input.receiveIdType)}`
    const body = {
      receive_id: input.receiveId,
      msg_type: input.msgType,
      content: toContent(input.content),
      uuid: larkIdempotencyUuid(input.uuid)
    }
    return parseMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body, input)).data)
    )
  }

  async replyMessage(input: {
    messageId: string
    msgType: OutboundMsgType
    content: string | LarkRawRecord
    replyInThread?: boolean
    uuid?: string
    assertCurrent?: () => void
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages/${enc(input.messageId)}/reply`
    const body = {
      msg_type: input.msgType,
      content: toContent(input.content),
      ...(input.replyInThread ? { reply_in_thread: true } : {}),
      uuid: larkIdempotencyUuid(input.uuid)
    }
    return parseMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body, input)).data)
    )
  }

  /** Shows a card in a group to one person only. Lark takes none in a direct chat or a topic group. */
  async sendPrivateCard(input: {
    chatId: string
    openId: string
    card: LarkRawRecord
  }): Promise<void> {
    await this.transport.authedJson('POST', '/open-apis/ephemeral/v1/send', {
      chat_id: input.chatId,
      open_id: input.openId,
      msg_type: 'interactive',
      card: input.card
    })
  }

  async patchCardMessage(
    messageId: string,
    card: string | LarkRawRecord,
    options?: { maxRateLimitRetries?: number }
  ): Promise<void> {
    await this.transport.authedJson(
      'PATCH',
      `/open-apis/im/v1/messages/${enc(messageId)}`,
      { content: toContent(card) },
      options
    )
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.transport.authedJson('DELETE', `/open-apis/im/v1/messages/${enc(messageId)}`)
  }

  private decodeListed = (rec: LarkRawRecord): LarkListedMessage | null => {
    const msg = decodeListedLarkMessage(rec)
    return msg?.senderId && msg.senderType === 'app'
      ? { ...msg, senderId: this.localAppId(msg.senderId) }
      : msg
  }

  async getMessage(
    messageId: string,
    options?: {
      maxRateLimitRetries?: number
      timeoutMs?: number
      cardMsgContentType?: 'user_card_content'
    }
  ): Promise<LarkListedMessage[]> {
    const card = options?.cardMsgContentType
    // Without user_id_type: asking for open_id returns a tagged bot's app id in its place.
    const path = `/open-apis/im/v1/messages/${enc(messageId)}${card ? `?card_msg_content_type=${card}` : ''}`
    const res = await this.transport.authedJson('GET', path, undefined, options)
    return mapPageItems(asLarkRecord(res.data), this.decodeListed).items
  }

  async listMessages(input: {
    containerId: string
    containerIdType?: 'chat' | 'thread'
    sortType?: 'ByCreateTimeAsc' | 'ByCreateTimeDesc'
    pageSize?: number
    pageToken?: string
    maxRateLimitRetries?: number
    timeoutMs?: number
    cardMsgContentType?: 'user_card_content'
  }): Promise<PageResult<LarkListedMessage>> {
    const q = pageQuery(
      {
        container_id_type: input.containerIdType ?? 'chat',
        container_id: input.containerId,
        ...(input.sortType ? { sort_type: input.sortType } : {}),
        ...(input.cardMsgContentType ? { card_msg_content_type: input.cardMsgContentType } : {}),
        page_size: String(input.pageSize ?? 20)
      },
      input.pageToken
    )
    const path = `/open-apis/im/v1/messages?${q}`
    const res = await this.transport.authedJson('GET', path, undefined, input)
    return mapPageItems(asLarkRecord(res.data), this.decodeListed)
  }

  async pinMessage(messageId: string): Promise<void> {
    await this.transport.authedJson('POST', '/open-apis/im/v1/pins', { message_id: messageId })
  }

  async unpinMessage(messageId: string): Promise<void> {
    await this.transport.authedJson('DELETE', `/open-apis/im/v1/pins/${enc(messageId)}`)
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
    fileType: 'stream' | 'pdf' | 'doc' | 'xls' | 'ppt'
    bytes: Buffer | Blob
    assertCurrent?: () => void
  }): Promise<{ fileKey: string }> {
    const form = new FormData()
    form.set('file_type', input.fileType)
    form.set('file_name', input.fileName)
    form.set('file', toBlob(input.bytes), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/files', form, input)
    return { fileKey: asLarkString(asLarkRecord(res.data)?.file_key) ?? '' }
  }

  async uploadImage(input: {
    fileName: string
    bytes: Buffer | Blob
    assertCurrent?: () => void
  }): Promise<{ imageKey: string }> {
    const form = new FormData()
    form.set('image_type', 'message')
    form.set('image', toBlob(input.bytes), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/images', form, input)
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
    options: {
      pageSize?: number
      pageToken?: string
      maxRateLimitRetries?: number
      timeoutMs?: number
      /** Throws on a page with parts missing, which otherwise looks like the last one. */
      wholeOnly?: boolean
    } = {}
  ): Promise<PageResult<LarkChatSummary>> {
    const q = pageQuery({ page_size: String(options.pageSize ?? 50) }, options.pageToken)
    const path = `/open-apis/im/v1/chats?${q}`
    const data = asLarkRecord(
      (await this.transport.authedJson('GET', path, undefined, options)).data
    )
    if (options.wholeOnly && !isWholeChatPage(data)) {
      throw new Error('Feishu / Lark sent an incomplete list of groups.')
    }
    return mapPageItems(data, (rec) => {
      const chatId = asLarkString(rec.chat_id)
      return chatId
        ? { chatId, name: asLarkString(rec.name) ?? chatId, avatar: asLarkString(rec.avatar) }
        : null
    })
  }

  async listChatMembers(
    chatId: string,
    options: { pageSize?: number; pageToken?: string; maxRateLimitRetries?: number } = {}
  ): Promise<PageResult<LarkChatMember>> {
    const q = pageQuery(
      { member_id_type: 'open_id', page_size: String(options.pageSize ?? 100) },
      options.pageToken
    )
    const path = `/open-apis/im/v1/chats/${enc(chatId)}/members?${q}`
    const res = await this.transport.authedJson('GET', path, undefined, options)
    return mapPageItems(asLarkRecord(res.data), (rec) => {
      const openId = asLarkString(rec.member_id)
      return openId ? { openId, name: asLarkString(rec.name) ?? openId } : null
    })
  }

  async getApplicationCreator(
    appId: string = this.transport.wireAppId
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
