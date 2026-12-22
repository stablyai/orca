// Normalized event and callback decoders for Feishu/Lark WebSocket Long Connection payloads.
import { isSingleCardGroup } from './lark-single-card-scope'
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

export type LarkMessageMention = {
  key: string
  openId?: string
  name?: string
}

export type LarkInboundMessageEvent = {
  appId: string
  eventId?: string
  messageId: string
  chatId: string
  chatType: string
  threadId?: string
  rootId?: string
  parentId?: string
  msgType: string
  content: string
  senderOpenId: string
  senderType: string
  mentions: LarkMessageMention[]
  createTime?: string
  /** Our own assistant wrote it for this person (lark-own-answers.ts). */
  writtenFor?: { openId: string; appId: string; botName: string }
}

export type LarkCardActionEvent = {
  appId: string
  operatorOpenId: string
  openMessageId: string
  openChatId: string
  token?: string
  actionTag?: string
  actionValue: LarkRawRecord
}

export type LarkCardActionResponse = {
  toast?: { type: 'info' | 'success' | 'warning' | 'error'; content: string }
  card?: { type: 'raw'; data: LarkRawRecord }
}

export type LarkBotChatEvent = {
  appId: string
  kind: 'added' | 'deleted'
  chatId: string
  chatName?: string
  operatorOpenId?: string
}

export function decodeLarkMentions(raw: unknown): LarkMessageMention[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const mentions: LarkMessageMention[] = []
  for (const entry of raw) {
    const rec = asLarkRecord(entry)
    const key = asLarkString(rec?.key)
    if (!rec || !key) {
      continue
    }
    const idRec = asLarkRecord(rec.id)
    mentions.push({
      key,
      openId: asLarkString(rec.id) ?? asLarkString(idRec?.open_id) ?? asLarkString(rec.open_id),
      name: asLarkString(rec.name)
    })
  }
  return mentions
}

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

export function decodeListedLarkMessage(rec: LarkRawRecord): LarkListedMessage | null {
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
}

export function decodeInboundMessageEvent(
  appId: string,
  raw: unknown
): LarkInboundMessageEvent | null {
  const root = asLarkRecord(raw)
  if (!root) {
    return null
  }
  const message = asLarkRecord(root.message)
  const sender = asLarkRecord(root.sender)
  const senderId = asLarkRecord(sender?.sender_id)
  const messageId = asLarkString(message?.message_id)
  const chatId = asLarkString(message?.chat_id)
  if (!message || !messageId || !chatId) {
    return null
  }
  return {
    appId,
    eventId: asLarkString(root.event_id),
    messageId,
    chatId,
    chatType: asLarkString(message.chat_type) ?? 'p2p',
    threadId: asLarkString(message.thread_id),
    rootId: asLarkString(message.root_id),
    parentId: asLarkString(message.parent_id),
    msgType: asLarkString(message.message_type) ?? 'text',
    content: asLarkString(message.content) ?? '',
    senderOpenId: asLarkString(senderId?.open_id) ?? '',
    senderType:
      asLarkString(sender?.sender_type) ??
      (message.chat_type === 'group' && isSingleCardGroup(appId, chatId) ? '' : 'user'),
    mentions: decodeLarkMentions(message.mentions),
    createTime: asLarkString(message.create_time)
  }
}

export function decodeCardActionEvent(appId: string, raw: unknown): LarkCardActionEvent | null {
  const root = asLarkRecord(raw)
  if (!root) {
    return null
  }
  const operator = asLarkRecord(root.operator)
  const action = asLarkRecord(root.action)
  const context = asLarkRecord(root.context)
  const operatorOpenId = asLarkString(operator?.open_id) ?? ''
  const openMessageId = asLarkString(context?.open_message_id) ?? asLarkString(root.open_message_id)
  const openChatId = asLarkString(context?.open_chat_id) ?? asLarkString(root.open_chat_id)
  if (!operatorOpenId || !openMessageId || !openChatId) {
    return null
  }
  return {
    appId,
    operatorOpenId,
    openMessageId,
    openChatId,
    token: asLarkString(root.token),
    actionTag: asLarkString(action?.tag),
    actionValue: asLarkRecord(action?.value) ?? {}
  }
}

export function decodeBotChatEvent(
  appId: string,
  kind: 'added' | 'deleted',
  raw: unknown
): LarkBotChatEvent | null {
  const root = asLarkRecord(raw)
  const chatId = asLarkString(root?.chat_id)
  if (!root || !chatId) {
    return null
  }
  const operatorId = asLarkRecord(root.operator_id)
  return {
    appId,
    kind,
    chatId,
    chatName: asLarkString(root.name),
    operatorOpenId: asLarkString(operatorId?.open_id)
  }
}
