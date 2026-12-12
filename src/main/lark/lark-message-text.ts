// Conversation ID helpers and message text/mention extraction for Feishu/Lark events.
import { asLarkRecord, asLarkString } from './lark-http-transport'
import type { LarkMessageMention } from './lark-ws-events'

/** A post node's text; an anchor keeps its destination beside a different label (`label (href)`)
 *  so the agent receives the address the label hides, without duplicating an already-visible URL. */
function postNodeText(node: unknown): string {
  const record = asLarkRecord(node)
  const text = asLarkString(record?.text) ?? ''
  const href = record?.tag === 'a' ? asLarkString(record.href) : undefined
  const label = text.trimEnd()
  if (!href || label === href) {
    return text
  }
  return label ? `${label} (${href})${text.slice(label.length)}` : href
}

export const larkReplyAccount = (appId: string): string => `lark:${appId}`

export function larkConversationExternalId(appId: string, containerId: string): string {
  return `${appId}:${containerId}`
}

export function parseLarkConversationExternalId(
  externalId: string
): { appId: string; containerId: string } | null {
  const idx = externalId.indexOf(':')
  if (idx <= 0 || idx === externalId.length - 1) {
    return null
  }
  return { appId: externalId.slice(0, idx), containerId: externalId.slice(idx + 1) }
}

// These message types carry only resource keys and metadata, never readable text.
const ATTACHMENT_ONLY_MSG_TYPES: ReadonlySet<string> = new Set([
  'image',
  'file',
  'audio',
  'media',
  'sticker'
])

export function extractLarkMessageText(
  msgType: string,
  content: string,
  mentions: readonly LarkMessageMention[],
  botOpenId?: string
): string | null {
  if (ATTACHMENT_ONLY_MSG_TYPES.has(msgType)) {
    return null
  }
  let rawText = content
  try {
    const parsed = asLarkRecord(JSON.parse(content))
    if (msgType === 'text') {
      rawText = asLarkString(parsed?.text) ?? ''
    } else if (msgType === 'post' && parsed) {
      const title = asLarkString(parsed.title)
      const rows = (Array.isArray(parsed.content) ? parsed.content : []).flatMap((row) =>
        Array.isArray(row) ? [row.map(postNodeText).join('')] : []
      )
      rawText = [title, ...rows].filter(Boolean).join('\n')
    }
  } catch {
    rawText = content
  }
  let cleaned = rawText
  for (const mention of mentions) {
    if (botOpenId && mention.openId === botOpenId) {
      const escaped = mention.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      cleaned = cleaned.replace(new RegExp(`${escaped}(?![A-Za-z0-9_])`, 'g'), '')
    }
  }
  return cleaned.trim()
}
