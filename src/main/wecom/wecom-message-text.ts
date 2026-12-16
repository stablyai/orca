// Conversation identity and readable text for WeCom callbacks.
import type { WeComChatType, WeComInboundBody } from './wecom-ws-types'

/** Message types that carry only media: the bot says it cannot read them instead of waking a turn. */
const ATTACHMENT_ONLY_TYPES: ReadonlySet<string> = new Set(['image', 'file', 'video', 'attachment'])

/**
 * A conversation's id names the bot, the chat type and the platform's own id, so two bots, or a
 * group and a direct chat that happen to share an id, can never answer into each other's chat.
 */
export function weComConversationExternalId(
  wecomBotId: string,
  chatType: WeComChatType,
  conversationId: string
): string {
  return `${wecomBotId}:${chatType}:${conversationId}`
}

export function parseWeComConversationExternalId(
  externalId: string
): { wecomBotId: string; chatType: WeComChatType; conversationId: string } | null {
  const first = externalId.indexOf(':')
  const second = externalId.indexOf(':', first + 1)
  if (first <= 0 || second <= first + 1 || second === externalId.length - 1) {
    return null
  }
  const chatType = externalId.slice(first + 1, second)
  if (chatType !== 'single' && chatType !== 'group') {
    return null
  }
  return {
    wecomBotId: externalId.slice(0, first),
    chatType,
    conversationId: externalId.slice(second + 1)
  }
}

/** The platform's chat type, or null for a frame this connector does not answer. */
export function weComChatType(body: WeComInboundBody): WeComChatType | null {
  return body.chattype === 'single' || body.chattype === 'group' ? body.chattype : null
}

/** Where a conversation's turn runs from, as an asker reads it. */
export function weComConversationIdOf(body: WeComInboundBody): string | null {
  const chatType = weComChatType(body)
  if (chatType === 'group') {
    return body.chatid ?? null
  }
  return body.from?.userid ?? null
}

/**
 * The words a message carries, or null when it has none an agent can read. Voice uses the
 * platform's own transcript; a mixed message joins its text parts and notes its pictures.
 */
export function extractWeComMessageText(body: WeComInboundBody): string | null {
  const msgtype = body.msgtype ?? ''
  if (msgtype === 'text') {
    return body.text?.content?.trim() || null
  }
  if (msgtype === 'voice') {
    const spoken = body.voice?.content?.trim()
    return spoken ? spoken : null
  }
  if (msgtype === 'mixed') {
    const parts = (body.mixed?.msg_item ?? []).map((item) =>
      item.msgtype === 'text' ? (item.text?.content ?? '').trim() : ''
    )
    const pictures = (body.mixed?.msg_item ?? []).filter((item) => item.msgtype === 'image').length
    const text = parts.filter(Boolean).join('\n').trim()
    if (!text) {
      return null
    }
    // The bot cannot read pictures, so it is told here rather than in a second message.
    return pictures > 0 ? `${text}\n[${pictures} image(s) not readable here]` : text
  }
  if (ATTACHMENT_ONLY_TYPES.has(msgtype)) {
    return null
  }
  return null
}
