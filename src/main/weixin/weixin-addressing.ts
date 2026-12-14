// Conversation ids for Weixin DMs (`weixin:<account>:<user>`) and what a routed message carries.
import type { Bot } from '../../shared/bot-types'
import type { WeixinMessage } from './weixin-api-types'
import type { WeixinAccountCredential } from './weixin-credential-store'

export type WeixinConversationRef = { ilinkBotId: string; userId: string }

export function weixinConversationExternalId(ref: WeixinConversationRef): string {
  return `weixin:${encodeURIComponent(ref.ilinkBotId)}:${encodeURIComponent(ref.userId)}`
}

export function parseWeixinConversationExternalId(id: string): WeixinConversationRef | null {
  const parts = id.split(':')
  if (parts.length !== 3 || parts[0] !== 'weixin') {
    return null
  }
  try {
    const ilinkBotId = decodeURIComponent(parts[1]!)
    const userId = decodeURIComponent(parts[2]!)
    return ilinkBotId && userId ? { ilinkBotId, userId } : null
  } catch {
    return null
  }
}

/** The delivery id of one inbound message; the reply outbox keeps it, so an answer finds its context. */
export function weixinDeliveryId(ilinkBotId: string, messageKey: string): string {
  return `wx:${encodeURIComponent(ilinkBotId)}:${messageKey}`
}

export function parseWeixinDeliveryId(
  deliveryId: string
): { ilinkBotId: string; messageKey: string } | null {
  const parts = deliveryId.split(':')
  if (parts.length < 4 || parts[0] !== 'wx') {
    return null
  }
  try {
    const ilinkBotId = decodeURIComponent(parts[1]!)
    // The message key keeps its own `m:`/`c:` prefix, so everything after it belongs to the key.
    const messageKey = parts.slice(2).join(':')
    return ilinkBotId && messageKey ? { ilinkBotId, messageKey } : null
  } catch {
    return null
  }
}

export type WeixinRoutedMessage = {
  kind: 'message'
  bot: Bot
  account: WeixinAccountCredential
  message: WeixinMessage
  externalId: string
  /** The inbound message's stable id, which its answer is bound to. */
  messageKey: string
  text: string
  senderId: string
  role: 'owner'
  isNewThread: boolean
  contextToken: string
}

export type WeixinRouteDecision =
  | { kind: 'ignore'; reason: WeixinIgnoreReason }
  | WeixinRoutedMessage

export const WEIXIN_IGNORE_REASONS = [
  'duplicate',
  'from_bot',
  'group_message',
  'no_context',
  'no_message_id',
  'no_text',
  'no_owner',
  'not_owner',
  'no_account'
] as const
export type WeixinIgnoreReason = (typeof WEIXIN_IGNORE_REASONS)[number]

/** Plain text of a user message: text items only, voice transcripts excluded (unsupported). */
export function weixinMessageText(message: WeixinMessage): string {
  const parts: string[] = []
  for (const item of message.item_list ?? []) {
    if (item.type === 1 && typeof item.text_item?.text === 'string') {
      parts.push(item.text_item.text)
    }
  }
  return parts.join('\n').trim()
}

export function weixinMessageDedupKey(message: WeixinMessage): string | null {
  const id = message.message_id
  if (typeof id === 'number') {
    return `m:${id}`
  }
  const clientId = message.client_id
  return clientId ? `c:${clientId}` : null
}
