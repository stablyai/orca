import { MAX_ASKER_IMAGES } from '../external-conversations/connector-asker-images'
import { asLarkRecord, asLarkString, type LarkRequestGuard } from './lark-http-transport'
import { ATTACHMENT_ONLY_MSG_TYPES } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'

export type Resource = {
  messageId: string
  type: 'image' | 'file'
  fileKey?: string
  name: string
  author?: string
}

export function resources(messageId: string, msgType: string, content: string): Resource[] {
  if (msgType !== 'post' && !ATTACHMENT_ONLY_MSG_TYPES.has(msgType)) {
    return []
  }
  let parsed
  try {
    parsed = asLarkRecord(JSON.parse(content))
  } catch {
    parsed = null
  }
  const nodes =
    msgType === 'post' && Array.isArray(parsed?.content) ? parsed.content.flat() : [parsed]
  const files: Resource[] = []
  for (const node of nodes) {
    const data = asLarkRecord(node)
    const kind = msgType === 'post' ? data?.tag : msgType
    if (kind === 'image' || kind === 'img') {
      files.push({
        messageId,
        type: 'image',
        fileKey: asLarkString(data?.image_key),
        name: 'image'
      })
    } else if (kind === 'file' || kind === 'media' || kind === 'audio') {
      const fallback = kind === 'audio' ? 'audio.opus' : kind === 'media' ? 'video.mp4' : 'file'
      files.push({
        messageId,
        type: 'file',
        fileKey: asLarkString(data?.file_key),
        name: asLarkString(data?.file_name) ?? fallback
      })
    } else if (kind === 'sticker') {
      files.push({ messageId, type: 'file', name: 'sticker' })
    }
    if (files.length > MAX_ASKER_IMAGES) {
      break
    }
  }
  return files
}

export async function getQuotedMessage(
  client: LarkRestClient,
  {
    messageId,
    chatId,
    skipThreadRoot
  }: { messageId: string; chatId: string; skipThreadRoot: boolean },
  guard: LarkRequestGuard
) {
  const response = await client.authedGet(
    `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}?user_id_type=open_id`,
    guard
  )
  const items = asLarkRecord(response.data)?.items
  const item = Array.isArray(items) ? asLarkRecord(items[0]) : null
  if (!item) {
    return null
  }
  if (item.message_id !== messageId || item.chat_id !== chatId) {
    return 'mismatch' as const
  }
  if (skipThreadRoot && asLarkString(item.thread_id)) {
    return null
  }
  const msgType = asLarkString(item.msg_type) ?? ''
  const content = asLarkString(asLarkRecord(item.body)?.content) ?? ''
  if (item.deleted !== false) {
    return resources(messageId, msgType, content).length ? ('unavailable' as const) : null
  }
  const sender = asLarkRecord(item.sender)
  return {
    fromApp: sender?.sender_type === 'app',
    senderOpenId:
      sender?.sender_type === 'user' && sender.id_type === 'open_id'
        ? asLarkString(sender.id)
        : undefined,
    msgType,
    content
  }
}
