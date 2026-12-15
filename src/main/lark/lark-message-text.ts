// Conversation ID helpers and message text/mention extraction for Feishu/Lark events.
import type { LarkRegion } from '../../shared/connector-bot-lark-contract'
import type { OwnerPlaceTarget } from '../local-connectors/chat-adapter'
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'
import type { LarkMessageMention } from './lark-ws-events'

/** A post node's text; an anchor keeps its destination beside a different label (`label (href)`)
 *  so the agent receives the address the label hides, without duplicating an already-visible URL.
 *  An at node yields its mention key ("@_user_1"), as a text message's text does, or nothing for the bot. */
function postNodeText(record: LarkRawRecord | null, botMentionKeys: ReadonlySet<string>): string {
  if (record?.tag === 'at') {
    const key = asLarkString(record.user_id) ?? ''
    return botMentionKeys.has(key) ? '' : key
  }
  const text = asLarkString(record?.text) ?? ''
  const href = record?.tag === 'a' ? asLarkString(record.href) : undefined
  const label = text.trimEnd()
  if (!href || label === href) {
    return text
  }
  return label ? `${label} (${href})${text.slice(label.length)}` : href
}

/** Joins a post row, keeping a mention key from running into a word or key the next node starts with. */
function postRowText(row: readonly unknown[], botMentionKeys: ReadonlySet<string>): string {
  let text = ''
  let afterMention = false
  for (const node of row) {
    const record = asLarkRecord(node)
    const part = postNodeText(record, botMentionKeys)
    if (!part) {
      continue
    }
    text += afterMention && /^[\w@]/.test(part) ? ` ${part}` : part
    afterMention = record?.tag === 'at'
  }
  return text
}

function postRowHasAttachment(row: unknown): boolean {
  return (
    Array.isArray(row) &&
    row.some((node) => {
      const tag = asLarkRecord(node)?.tag
      return tag === 'img' || tag === 'media'
    })
  )
}

export const larkReplyAccount = (appId: string): string => `lark:${appId}`

const LARK_OPEN_ID_PREFIX = 'open_id:'

export const larkOwnerOpenIdContainer = (openId: string): string =>
  `${LARK_OPEN_ID_PREFIX}${openId}`

export function parseLarkOwnerOpenIdContainer(containerId: string): string | null {
  if (!containerId.startsWith(LARK_OPEN_ID_PREFIX)) {
    return null
  }
  const openId = containerId.slice(LARK_OPEN_ID_PREFIX.length)
  return openId || null
}

/** Resolves the paired owner DM destination for proactive Feishu/Lark posts (addressed by open_id). */
export function larkOwnerPlace(app: {
  appId: string
  ownerOpenId?: string
  region?: LarkRegion
}): OwnerPlaceTarget | null {
  if (!app.ownerOpenId) {
    return null
  }
  const containerId = larkOwnerOpenIdContainer(app.ownerOpenId)
  return {
    source: 'lark',
    place: { kind: 'dm', chatId: containerId },
    externalId: larkConversationExternalId(app.appId, containerId),
    account: larkReplyAccount(app.appId),
    label: app.region === 'feishu' ? 'your Feishu DM' : 'your Lark DM'
  }
}

export async function resolveLarkOwnerPlace<
  TApp extends { appId: string; botId: string; ownerOpenId?: string; region?: LarkRegion }
>(
  appsCache: ReadonlyMap<string, TApp>,
  getSaved: (botId: string) => Promise<readonly TApp[]>,
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const cached = [...appsCache.values()].find((a) => a.botId === botId && a.ownerOpenId)
  const app = cached ?? (await getSaved(botId).catch(() => [])).find((a) => a.ownerOpenId)
  return app ? larkOwnerPlace(app) : null
}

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
export const ATTACHMENT_ONLY_MSG_TYPES: ReadonlySet<string> = new Set([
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
  const botMentionKeys = new Set(
    botOpenId ? mentions.filter((m) => m.openId === botOpenId).map((m) => m.key) : []
  )
  let rawText = content
  let postRows: unknown[] | undefined
  try {
    const parsed = asLarkRecord(JSON.parse(content))
    if (msgType === 'text') {
      rawText = asLarkString(parsed?.text) ?? ''
    } else if (msgType === 'post') {
      const title = asLarkString(parsed?.title)
      if (!title && !Array.isArray(parsed?.content)) {
        return null
      }
      postRows = Array.isArray(parsed?.content) ? parsed.content : []
      const rows = postRows.flatMap((row) =>
        Array.isArray(row) ? [postRowText(row, botMentionKeys)] : []
      )
      rawText = [title, ...rows].filter(Boolean).join('\n')
    }
  } catch {
    if (msgType === 'post') {
      return null
    }
    rawText = content
  }
  let cleaned = rawText
  for (const key of botMentionKeys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    cleaned = cleaned.replace(new RegExp(`${escaped}(?![A-Za-z0-9_])`, 'g'), '')
  }
  const text = cleaned.trim()
  return !text && postRows?.some(postRowHasAttachment) ? null : text
}
