// Conversation ID helpers and message text/mention extraction for Feishu/Lark events.
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import { escapeRegex } from '../../shared/text/regex-escaping'
import { resolveLarkCardMentions } from './lark-action-refs'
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

export function parseLarkOwnerOpenIdContainer(containerId: string): string | null {
  if (!containerId.startsWith(LARK_OPEN_ID_PREFIX)) {
    return null
  }
  const openId = containerId.slice(LARK_OPEN_ID_PREFIX.length)
  return openId || null
}

/** Resolves the most recently used paired owner DM destination for proactive Feishu/Lark posts. */
export async function resolveLarkOwnerPlace<
  TApp extends { appId: string; botId: string; ownerOpenId?: string }
>(
  appsCache: ReadonlyMap<string, TApp>,
  credentialStore: { getAppsForBot(botId: string): Promise<readonly TApp[]> },
  stateStore: { listSeenPeople(appId: string): readonly { openId: string; lastSeenAt: number }[] },
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const byId = new Map<string, TApp>()
  for (const app of appsCache.values()) {
    if (app.botId === botId && app.ownerOpenId) {
      byId.set(app.appId, app)
    }
  }
  for (const app of await credentialStore.getAppsForBot(botId).catch(() => [])) {
    if (app.ownerOpenId && !byId.has(app.appId)) {
      byId.set(app.appId, app)
    }
  }
  let best: OwnerPlaceTarget | null = null
  for (const app of byId.values()) {
    const lastUsedAt =
      stateStore.listSeenPeople(app.appId).find((p) => p.openId === app.ownerOpenId)?.lastSeenAt ??
      0
    if (!best || lastUsedAt > best.lastUsedAt) {
      best = {
        source: 'lark',
        externalId: larkConversationExternalId(
          app.appId,
          `${LARK_OPEN_ID_PREFIX}${app.ownerOpenId!}`
        ),
        label: 'your Feishu / Lark DM',
        lastUsedAt
      }
    }
  }
  return best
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

const EMPTY_KEYS: ReadonlySet<string> = new Set()

export function isLarkBroadcastMention(
  mention: Pick<LarkMessageMention, 'key' | 'openId'>
): boolean {
  const key = mention.key.trim().toLowerCase()
  const openId = mention.openId?.trim().toLowerCase()
  return key === '@_all' || key === '@all' || openId === 'all'
}

export function isLarkAddressedToOther(
  mentions: readonly LarkMessageMention[],
  botOpenId?: string
): boolean {
  if (
    !botOpenId ||
    mentions.length === 0 ||
    mentions.some((m) => m.openId === botOpenId) ||
    mentions.some(isLarkBroadcastMention)
  ) {
    return false
  }
  return true
}

// Single-pass longest-key-first replacement avoids prefix collisions, cascading rewrites, and `$` expansion.
export function replaceLarkMentionPlaceholders(
  text: string,
  mentions: readonly LarkMessageMention[],
  stripKeys: ReadonlySet<string> = EMPTY_KEYS
): string {
  const replacements = new Map<string, string>()
  for (const key of stripKeys) {
    if (key) {
      replacements.set(key, '')
    }
  }
  for (const mention of mentions) {
    if (!mention.key || replacements.has(mention.key)) {
      continue
    }
    if (isLarkBroadcastMention(mention)) {
      if (mention.key.toLowerCase() !== '@all') {
        replacements.set(mention.key, '@all')
      }
      continue
    }
    const name = mention.name?.trim()
    if (name) {
      replacements.set(mention.key, `@${name}`)
    }
  }
  if (replacements.size === 0) {
    return text
  }
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(`(?:${keys.map(escapeRegex).join('|')})(?![A-Za-z0-9_])`, 'g')
  return text.replace(pattern, (match) => replacements.get(match) ?? match)
}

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
  const text = replaceLarkMentionPlaceholders(rawText, mentions, botMentionKeys).trim()
  return !text && postRows?.some(postRowHasAttachment) ? null : text
}

function extractCardNodeText(node: unknown): string {
  const rec = asLarkRecord(node)
  if (!rec) {
    return ''
  }
  const text =
    asLarkString(rec.content) ??
    asLarkString(rec.text) ??
    asLarkString(asLarkRecord(rec.text)?.content)
  if (text) {
    return text
  }
  if (rec.tag === 'at') {
    const name = asLarkString(rec.user_name) ?? asLarkString(rec.user_id)
    return name ? `@${name}` : ''
  }
  return ''
}

/** Extracts text from a Feishu interactive card (Card 2.0 body or 2D im/v1/messages read-back). */
export function extractLarkCardText(content: string | undefined): string {
  try {
    const parsed = content ? asLarkRecord(JSON.parse(content)) : null
    if (!parsed) {
      return '[card]'
    }
    const lines: string[] = []
    const title =
      asLarkString(parsed.title) ??
      asLarkString(asLarkRecord(asLarkRecord(parsed.header)?.title)?.content)
    if (title?.trim()) {
      lines.push(title.trim())
    }
    const bodyEl = asLarkRecord(parsed.body)?.elements
    const elements = Array.isArray(bodyEl)
      ? bodyEl
      : Array.isArray(parsed.elements)
        ? parsed.elements
        : []
    for (const item of elements) {
      const row = Array.isArray(item)
        ? item.map(extractCardNodeText).join('').trim()
        : extractCardNodeText(item).trim()
      if (row) {
        lines.push(row)
      }
    }
    return lines.length > 0 ? lines.join('\n') : '[card]'
  } catch {
    return '[card]'
  }
}

/** Renders a listed Feishu message for topic history or CLI `read` (cards, mentions, deleted, attachments). */
export function formatLarkListedMessage(
  msg: {
    msgType: string
    bodyContent?: string
    deleted?: boolean
    mentions?: readonly LarkMessageMention[]
  },
  options?: {
    botOpenId?: string
    localCardText?: string
    mentionNames?: ReadonlyMap<string, string>
    placeholder?: boolean
  }
): string | null {
  if (msg.deleted) {
    return options?.placeholder ? '[deleted message]' : null
  }
  if (msg.msgType === 'interactive') {
    return resolveLarkCardMentions(
      options?.localCardText || extractLarkCardText(msg.bodyContent),
      options?.mentionNames
    )
  }
  if (msg.msgType === 'merge_forward') {
    return '[Merged and forwarded messages]'
  }
  if (options?.placeholder && ATTACHMENT_ONLY_MSG_TYPES.has(msg.msgType)) {
    return `[${msg.msgType}]`
  }
  const mentions = msg.mentions ?? []
  const extracted = extractLarkMessageText(
    msg.msgType,
    msg.bodyContent ?? '',
    mentions,
    options?.botOpenId
  )
  if (!extracted) {
    return options?.placeholder ? `[${msg.msgType}]` : null
  }
  const text = extracted.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text || (options?.placeholder ? `[${msg.msgType}]` : null)
}
