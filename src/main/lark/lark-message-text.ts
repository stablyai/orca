// Conversation ID helpers and message text/mention extraction for Feishu/Lark events.
import { createHash, randomUUID } from 'node:crypto'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import { escapeRegex } from '../../shared/text/regex-escaping'
import { resolveLarkCardMentions } from './lark-action-refs'
import { extractLarkCardText, isOriginalLarkCard2, larkTextWithAddress } from './lark-card-text'
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'
import type { LarkStateStore, LarkThreadRecord } from './lark-state-store'
import type { LarkInboundMessageEvent, LarkMessageMention } from './lark-ws-events'

export { extractLarkCardText }

/** A post node's text, with the address a link hides.
 *  An at node yields its mention key ("@_user_1"), as a text message's text does, or nothing for the bot. */
function postNodeText(record: LarkRawRecord | null, botMentionKeys: ReadonlySet<string>): string {
  if (record?.tag === 'at') {
    const key = asLarkString(record.user_id) ?? ''
    return botMentionKeys.has(key) ? '' : key
  }
  const text = asLarkString(record?.text) ?? ''
  return record?.tag === 'a' ? larkTextWithAddress(text, record.href) : text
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

/** A person's DM before its chat is known. */
export const larkOwnerExternalId = (appId: string, openId: string): string =>
  larkConversationExternalId(appId, `${LARK_OPEN_ID_PREFIX}${openId}`)

/** Resolves the most recently used paired owner DM destination for proactive Feishu/Lark posts. */
export async function resolveLarkOwnerPlace<
  TApp extends { appId: string; botId: string; ownerOpenId?: string }
>(
  appsCache: ReadonlyMap<string, TApp>,
  credentialStore: { getAppsForBot(botId: string): Promise<readonly TApp[]> },
  stateStore: {
    listSeenPeople(
      appId: string
    ): readonly { openId: string; lastSeenAt: number; dmChatId?: string }[]
  },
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
    const owner = stateStore.listSeenPeople(app.appId).find((p) => p.openId === app.ownerOpenId)
    const lastUsedAt = owner?.lastSeenAt ?? 0
    if (!best || lastUsedAt > best.lastUsedAt) {
      best = {
        source: 'lark',
        // Their own conversation once they have written in it.
        externalId: owner?.dmChatId
          ? larkConversationExternalId(app.appId, owner.dmChatId)
          : larkOwnerExternalId(app.appId, app.ownerOpenId!),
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

/** The tracked thread a group message belongs to; none when it would open its own. */
export function findLarkGroupThread(
  stateStore: Pick<LarkStateStore, 'findThread' | 'listThreadsForApp'>,
  { appId, threadId, rootId }: Pick<LarkInboundMessageEvent, 'appId' | 'threadId' | 'rootId'>
): LarkThreadRecord | null {
  const thread = threadId ? stateStore.findThread(appId, { threadId }) : null
  if (thread || !rootId) {
    return thread
  }
  // Only plain-reply fallbacks (non-omt_ IDs) match by root_id; real omt_* threads require thread_id.
  const byRoot = stateStore.findThread(appId, { rootMessageId: rootId })
  // Over quota none was opened yet, so only a message inside the later topic belongs to it.
  const follows = (t: LarkThreadRecord): boolean =>
    t.rootMessageId === rootId &&
    !t.threadId.startsWith('omt_') &&
    (!t.unopened || threadId !== undefined)
  return byRoot && !follows(byRoot)
    ? (stateStore.listThreadsForApp(appId).find(follows) ?? null)
    : byRoot
}

// These message types carry only resource keys and metadata, never readable text.
export const ATTACHMENT_ONLY_MSG_TYPES: ReadonlySet<string> = new Set([
  'image',
  'file',
  'audio',
  'media',
  'sticker'
])

// The lookahead takes only a closed tag, so an unclosed one can't backtrack for seconds.
const CARD_MENTION =
  /<at\b(?=[^<>]*>[^<]*<\/at>)[^<>]*\bmention_key=["']?(@_user_\d+)[^<>]*>[^<]*<\/at>/gi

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

function mentionReplacements(
  mentions: readonly LarkMessageMention[],
  stripKeys: ReadonlySet<string>
): Map<string, string> {
  const replacements = new Map<string, string>(
    [...stripKeys].filter(Boolean).map((key) => [key, ''])
  )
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
  return replacements
}

// Single-pass longest-key-first replacement avoids prefix collisions, cascading rewrites, and `$` expansion.
export function replaceLarkMentionPlaceholders(
  text: string,
  mentions: readonly LarkMessageMention[],
  stripKeys: ReadonlySet<string> = EMPTY_KEYS
): string {
  const replacements = mentionReplacements(mentions, stripKeys)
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
    } else if (msgType === 'interactive') {
      if (parsed?.user_dsl || parsed?.schema === '2.0') {
        // In a sender's original card only a tag carries a mention key. A cell can say "@_user_1".
        const replacements = mentionReplacements(mentions, botMentionKeys)
        return extractLarkCardText(content, (text, formatName) =>
          text.replace(CARD_MENTION, (tag, key, offset) => {
            const name = formatName(replacements.get(key) ?? key, offset)
            const next = text[offset + tag.length]
            return next && !/\s/.test(next) ? `${name} ` : name
          })
        ).trim()
      }
      // Its tags hold the sender's ids; the key each one carries names this app's mention.
      rawText = extractLarkCardText(content).replace(CARD_MENTION, '$1 ')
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

/** Renders a listed Feishu message for topic history or CLI `read` (cards, mentions, deleted, attachments). */
export function formatLarkListedMessage(
  msg: {
    msgType: string
    bodyContent?: string
    deleted?: boolean
    mentions?: readonly LarkMessageMention[]
  },
  options?: {
    localCardText?: string
    mentionNames?: ReadonlyMap<string, string>
    placeholder?: boolean
  }
): string | null {
  if (msg.deleted) {
    return options?.placeholder ? '[deleted message]' : null
  }
  const mentions = (msg.mentions ?? []).map((m) =>
    m.name?.trim() || !m.openId ? m : { ...m, name: options?.mentionNames?.get(m.openId) }
  )
  if (msg.msgType === 'interactive') {
    const people = mentions.filter((mention) => !isLarkBroadcastMention(mention))
    const original = isOriginalLarkCard2(msg.bodyContent)
    if (!options?.localCardText && original) {
      return extractLarkCardText(msg.bodyContent, (text, formatName) =>
        resolveLarkCardMentions(text, people, options?.mentionNames, formatName)
      )
    }
    const text = options?.localCardText || extractLarkCardText(msg.bodyContent)
    return resolveLarkCardMentions(
      // Only Lark's normal form holds mention keys; an original can say "@_user_1" in its own words.
      original ? text : replaceLarkMentionPlaceholders(text, people),
      people,
      options?.mentionNames
    )
  }
  if (msg.msgType === 'merge_forward') {
    return '[Merged and forwarded messages]'
  }
  if (options?.placeholder && ATTACHMENT_ONLY_MSG_TYPES.has(msg.msgType)) {
    return `[${msg.msgType}]`
  }
  const extracted = extractLarkMessageText(msg.msgType, msg.bodyContent ?? '', mentions)
  if (!extracted) {
    return options?.placeholder ? `[${msg.msgType}]` : null
  }
  const text = extracted.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text || (options?.placeholder ? `[${msg.msgType}]` : null)
}

const LARK_UUID_MAX_CHARS = 50

/** Lark's im/v1 message APIs reject `uuid` longer than 50 chars (code 99992402). */
export function larkIdempotencyUuid(uuid?: string): string {
  if (!uuid) {
    return randomUUID()
  }
  if (uuid.length <= LARK_UUID_MAX_CHARS) {
    return uuid
  }
  return `h:${createHash('sha256')
    .update(uuid)
    .digest('hex')
    .slice(0, LARK_UUID_MAX_CHARS - 2)}`
}
