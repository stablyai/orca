// Inbound DingTalk robot message decoding, mention stripping, external ids, and outbound Markdown shaping.
import { asDingTalkRecord, asDingTalkString } from './dingtalk-http'

export type DingTalkInboundMessage = {
  clientId: string
  msgId: string
  openConversationId: string
  conversationType: 'dm' | 'group'
  conversationTitle?: string
  senderStaffId?: string
  senderId?: string
  senderNick: string
  chatbotUserId?: string
  /** The robot was @mentioned (DingTalk's own flag, or the robot's id among the mentions). */
  mentionedBot: boolean
  msgType: string
  /** Plain text the agent can read, or null for content it can't (pictures, files, video). */
  text: string | null
  sessionWebhook?: string
  sessionWebhookExpiresAt?: number
  createAt?: number
}

const num = (value: unknown): number | undefined => {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

// DingTalk puts U+2005 after mentions; NBSP and other wide spaces show up from mobile clients.
const WIDE_SPACES = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g

function extractText(msgType: string, data: Record<string, unknown>): string | null {
  if (msgType === 'text') {
    return asDingTalkString(asDingTalkRecord(data.text)?.content) ?? ''
  }
  const content = asDingTalkRecord(data.content)
  if (msgType === 'richText') {
    const parts = Array.isArray(content?.richText) ? content.richText : []
    const texts = parts.flatMap((part) => {
      const text = asDingTalkRecord(part)?.text
      return typeof text === 'string' ? [text] : []
    })
    return texts.length > 0 ? texts.join('') : null
  }
  if (msgType === 'audio') {
    return asDingTalkString(content?.recognition) ?? null
  }
  return null
}

const LEADING_MENTION = /^@\S+\s*/u

/** Removes the robot's own @mention wherever it sits, other mentions stay. Without the robot's name, a
 *  group message loses only its leading mention, which is where DingTalk puts the robot's. */
export function stripBotMention(
  text: string,
  robotName: string | undefined,
  isGroup = true
): string {
  let out = text.replace(WIDE_SPACES, ' ').trim()
  if (robotName) {
    const escaped = robotName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(^|\\s)@${escaped}(?=[\\s\\p{P}]|$)`, 'gu'), '$1')
  } else if (isGroup) {
    out = out.replace(LEADING_MENTION, '')
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

/** Text with every leading @mention removed, for matching commands like `stop` or `1 ABC123`. */
export function commandText(text: string): string {
  let out = text.replace(WIDE_SPACES, ' ').trim()
  while (LEADING_MENTION.test(out)) {
    out = out.replace(LEADING_MENTION, '')
  }
  return out.trim()
}

export function decodeDingTalkMessage(
  clientId: string,
  rawData: string,
  robotName?: string
): DingTalkInboundMessage | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawData)
  } catch {
    return null
  }
  const data = asDingTalkRecord(parsed)
  const msgId = asDingTalkString(data?.msgId)
  const openConversationId = asDingTalkString(data?.conversationId)
  const type = String(data?.conversationType ?? '')
  if (!data || !msgId || !openConversationId || (type !== '1' && type !== '2')) {
    return null
  }
  const msgType = asDingTalkString(data.msgtype) ?? 'unknown'
  const chatbotUserId = asDingTalkString(data.chatbotUserId)
  const atUsers = Array.isArray(data.atUsers) ? data.atUsers : []
  // Robots have no staffId among the mentions: match DingTalk's flag or the robot's dingtalkId.
  const mentionedBot =
    data.isInAtList === true ||
    (chatbotUserId !== undefined &&
      atUsers.some((entry) => asDingTalkRecord(entry)?.dingtalkId === chatbotUserId))
  const raw = extractText(msgType, data)
  return {
    clientId,
    msgId,
    openConversationId,
    conversationType: type === '1' ? 'dm' : 'group',
    ...(asDingTalkString(data.conversationTitle)
      ? { conversationTitle: asDingTalkString(data.conversationTitle) }
      : {}),
    ...(asDingTalkString(data.senderStaffId)
      ? { senderStaffId: asDingTalkString(data.senderStaffId) }
      : {}),
    ...(asDingTalkString(data.senderId) ? { senderId: asDingTalkString(data.senderId) } : {}),
    senderNick: asDingTalkString(data.senderNick) ?? '',
    ...(chatbotUserId ? { chatbotUserId } : {}),
    mentionedBot,
    msgType,
    text: raw === null ? null : stripBotMention(raw, robotName, type === '2'),
    ...(asDingTalkString(data.sessionWebhook)
      ? { sessionWebhook: asDingTalkString(data.sessionWebhook) }
      : {}),
    ...(num(data.sessionWebhookExpiredTime) !== undefined
      ? { sessionWebhookExpiresAt: num(data.sessionWebhookExpiredTime) }
      : {}),
    ...(num(data.createAt) !== undefined ? { createAt: num(data.createAt) } : {})
  }
}

export type DingTalkConversationTarget =
  | { clientId: string; kind: 'dm'; staffId: string }
  | { clientId: string; kind: 'group'; openConversationId: string }

export function dingtalkConversationExternalId(target: DingTalkConversationTarget): string {
  return target.kind === 'dm'
    ? `dingtalk:${target.clientId}:dm:${target.staffId}`
    : `dingtalk:${target.clientId}:group:${target.openConversationId}`
}

export function parseDingTalkConversationExternalId(id: string): DingTalkConversationTarget | null {
  const [prefix, clientId, kind, ...rest] = id.split(':')
  // Rejoin the tail: an id with a colon in it must round-trip, not be cut.
  const tail = rest.join(':')
  if (prefix !== 'dingtalk' || !clientId || !tail) {
    return null
  }
  if (kind === 'dm') {
    return { clientId, kind, staffId: tail }
  }
  return kind === 'group' ? { clientId, kind, openConversationId: tail } : null
}

export const dingtalkReplyAccount = (clientId: string): string => `dingtalk:${clientId}`

// Accepts the dialog's `pair <code>` and dsh-dingtalk's `/bind <code>`, after width/format folding.
const PAIRING_COMMAND = /^(?:pair|\/bind)\s+(\d+)$/i

export function parseDingTalkPairingCommand(text: string): string | undefined {
  const folded = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .trim()
  return PAIRING_COMMAND.exec(folded)?.[1]
}

const STOP_COMMAND = /^(?:stop|\/stop|停止|停下)$/i
export const isDingTalkStopCommand = (text: string): boolean => STOP_COMMAND.test(text.trim())

const PROMPT_ANSWER = /^(\d{1,2})\s+([A-Z0-9]{6})$/i
export function parseDingTalkPromptAnswer(text: string): { index: number; code: string } | null {
  const match = PROMPT_ANSWER.exec(text.normalize('NFKC').trim())
  return match ? { index: Number(match[1]), code: match[2].toUpperCase() } : null
}

const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|?\s*:?-+:?\s*)+\|?\s*$/
const TABLE_ROW = /^\s*\|?.*\|.*\|?\s*$/
const BLOCK_START =
  /^(\s{0,3}(?:[-*+]|\d+[.)]) )|(\s{0,3}\|)|(\s{0,3}#{1,6}\s)|(\s{0,3}[-*_]\s*[-*_]\s*[-*_])/
const FENCE = /^\s{0,3}```/
const QUOTE = /^\s{0,3}>\s?/

/** DingTalk's AI card renderer: single newlines become `<br>` outside code, quotes merge, tables get a blank line. */
export function normalizeForCard(markdown: string): string {
  const source = markdown.replace(/\r\n?/g, '\n').split('\n')
  const lines: string[] = []
  for (let i = 0; i < source.length; i++) {
    const prev = source[i - 1]
    if (
      i > 0 &&
      TABLE_ROW.test(source[i]) &&
      TABLE_DIVIDER.test(source[i + 1] ?? '') &&
      prev.trim() !== '' &&
      !TABLE_ROW.test(prev)
    ) {
      lines.push('')
    }
    lines.push(source[i])
  }
  const merged: string[] = []
  let quote: string[] = []
  let inCode = false
  const flushQuote = (): void => {
    if (quote.length > 0) {
      merged.push(quote.join('<br>'))
      quote = []
    }
  }
  for (const line of lines) {
    const fence = FENCE.test(line)
    if (inCode || fence) {
      flushQuote()
      merged.push(line)
      if (fence) {
        inCode = !inCode
      }
      continue
    }
    if (QUOTE.test(line)) {
      quote.push(quote.length === 0 ? line : line.replace(QUOTE, ''))
    } else {
      flushQuote()
      merged.push(line)
    }
  }
  flushQuote()
  let out = ''
  inCode = false
  for (let i = 0; i < merged.length; i++) {
    const cur = merged[i]
    const nextInCode = FENCE.test(cur) ? !inCode : inCode
    if (i < merged.length - 1) {
      const next = merged[i + 1]
      const keep =
        nextInCode ||
        FENCE.test(cur) ||
        cur === '' ||
        next === '' ||
        FENCE.test(next) ||
        BLOCK_START.test(next)
      out += cur + (keep ? '\n' : '<br>')
    } else {
      out += cur
    }
    inCode = nextInCode
  }
  return out
}

/** Splits Markdown into chunks of at most `limit` chars on line boundaries, reopening code fences. */
export function splitDingTalkMarkdown(markdown: string, limit: number): string[] {
  if (markdown.length <= limit) {
    return [markdown]
  }
  const chunks: string[] = []
  let buffer: string[] = []
  let size = 0
  let fence: string | null = null
  const reserve = 4
  const flush = (): void => {
    if (buffer.length === 0) {
      return
    }
    chunks.push(fence ? `${buffer.join('\n')}\n\`\`\`` : buffer.join('\n'))
    buffer = fence ? [fence] : []
    size = fence ? fence.length : 0
  }
  const push = (line: string): void => {
    size += (buffer.length > 0 ? 1 : 0) + line.length
    buffer.push(line)
  }
  for (const original of markdown.split('\n')) {
    const pieces: string[] = []
    for (let rest = original; ;) {
      const room = Math.max(1, limit - reserve - (fence ? fence.length + 1 : 0))
      if (rest.length <= room) {
        pieces.push(rest)
        break
      }
      pieces.push(rest.slice(0, room))
      rest = rest.slice(room)
    }
    for (const line of pieces) {
      if (buffer.length > 0 && size + 1 + line.length > limit - reserve) {
        flush()
      }
      push(line)
    }
    if (FENCE.test(original)) {
      fence = fence ? null : original.trim()
    }
  }
  if (buffer.length > 0 && !(fence && buffer.length === 1 && buffer[0] === fence)) {
    chunks.push(buffer.join('\n'))
  }
  return chunks
}

/** A short card/message title from the first readable line. */
export function markdownTitle(markdown: string, fallback: string): string {
  for (const line of markdown.split('\n')) {
    const cleaned = line.replace(/^[#>*\-\s`]+/, '').trim()
    if (cleaned) {
      return cleaned.slice(0, 20)
    }
  }
  return fallback
}
