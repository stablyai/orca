// Resolves outbound @-mentions in group replies into Feishu/Lark native <at> tags.
import { LARK_CARD_MAX_BYTES } from './lark-cards'
import type { LarkChatActor } from './lark-http-response'

const ASCII_WORD_RE = /[A-Za-z0-9_]/
const AT_TAG_RE = /<at\b[^>]*>[\s\S]*?<\/at>/g

export const LARK_MENTION_TEXT_MAX_BYTES = LARK_CARD_MAX_BYTES

export type FormattedLarkMentions = {
  text: string
  hasMentions: boolean
  mentionedOpenIds: string[]
}

export type LarkMentionTextDelivery =
  | { mode: 'text'; text: string }
  | { mode: 'file_upload'; previewText: string; fileName: string; fileBytes: Buffer }

type MentionCandidate = {
  openId: string
  name: string
  lowerName: string
  endsWithAsciiWord: boolean
}

const XML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;'
}

const escapeXml = (value: string): string => value.replace(/[&<>"]/g, (ch) => XML_ESCAPE[ch] ?? ch)

function buildMentionCandidates(
  actors: readonly LarkChatActor[],
  options: { selfOpenId?: string; selfAppId?: string }
): MentionCandidate[] {
  const byLowerName = new Map<string, LarkChatActor | 'ambiguous'>()
  for (const actor of actors) {
    if (!actor.openId || actor.openId === options.selfOpenId) {
      continue
    }
    if (options.selfAppId && actor.appId === options.selfAppId) {
      continue
    }
    const name = actor.name.trim()
    if (!name || (name === actor.openId && actor.openId.startsWith('ou_'))) {
      continue
    }
    const key = name.toLowerCase()
    const existing = byLowerName.get(key)
    if (!existing) {
      byLowerName.set(key, { ...actor, name })
    } else if (existing !== 'ambiguous' && existing.openId !== actor.openId) {
      // Never guess when two actors in the same chat share a display name.
      byLowerName.set(key, 'ambiguous')
    }
  }
  const candidates: MentionCandidate[] = []
  for (const [lowerName, entry] of byLowerName) {
    if (entry === 'ambiguous') {
      continue
    }
    candidates.push({
      openId: entry.openId,
      name: entry.name,
      lowerName,
      endsWithAsciiWord: ASCII_WORD_RE.test(entry.name.at(-1) ?? '')
    })
  }
  candidates.sort((a, b) => b.name.length - a.name.length)
  return candidates
}

/** Returns end index of a fenced code block starting at `start`, or -1 if not a fence opener. */
function findFencedCodeBlockEnd(text: string, start: number): number {
  if (start > 0 && text[start - 1] !== '\n') {
    return -1
  }
  let pos = start
  while (pos < text.length && pos - start < 3 && text[pos] === ' ') {
    pos += 1
  }
  const fenceChar = text[pos]
  if (fenceChar !== '`' && fenceChar !== '~') {
    return -1
  }
  let fenceLen = 0
  while (pos + fenceLen < text.length && text[pos + fenceLen] === fenceChar) {
    fenceLen += 1
  }
  if (fenceLen < 3) {
    return -1
  }
  const lineEnd = text.indexOf('\n', pos + fenceLen)
  const info = lineEnd === -1 ? text.slice(pos + fenceLen) : text.slice(pos + fenceLen, lineEnd)
  if (fenceChar === '`' && info.includes('`')) {
    return -1
  }
  if (lineEnd === -1) {
    return text.length
  }
  let cursor = lineEnd + 1
  while (cursor < text.length) {
    const nextLineEnd = text.indexOf('\n', cursor)
    const endOfLine = nextLineEnd === -1 ? text.length : nextLineEnd
    let indent = 0
    while (cursor + indent < endOfLine && indent < 3 && text[cursor + indent] === ' ') {
      indent += 1
    }
    let closeLen = 0
    while (
      cursor + indent + closeLen < endOfLine &&
      text[cursor + indent + closeLen] === fenceChar
    ) {
      closeLen += 1
    }
    if (closeLen >= fenceLen) {
      let rest = cursor + indent + closeLen
      while (
        rest < endOfLine &&
        (text[rest] === ' ' || text[rest] === '\t' || text[rest] === '\r')
      ) {
        rest += 1
      }
      if (rest === endOfLine) {
        return nextLineEnd === -1 ? text.length : nextLineEnd + 1
      }
    }
    if (nextLineEnd === -1) {
      return text.length
    }
    cursor = nextLineEnd + 1
  }
  return text.length
}

/** Returns end index of an inline code span starting at `start`, or the opening run end if unclosed. */
function findInlineCodeSpanEnd(text: string, start: number): number {
  let ticks = 0
  while (start + ticks < text.length && text[start + ticks] === '`') {
    ticks += 1
  }
  let pos = start + ticks
  while (pos < text.length) {
    if (text[pos] !== '`') {
      pos += 1
      continue
    }
    let run = 0
    while (pos + run < text.length && text[pos + run] === '`') {
      run += 1
    }
    if (run === ticks) {
      return pos + run
    }
    pos += run
  }
  return start + ticks
}

function findExistingAtTagEnd(text: string, start: number): number {
  if (!text.startsWith('<at ', start)) {
    return -1
  }
  const openEnd = text.indexOf('>', start + 4)
  if (openEnd === -1 || text.slice(start + 4, openEnd).includes('\n')) {
    return -1
  }
  const closeIdx = text.indexOf('</at>', openEnd + 1)
  return closeIdx === -1 ? -1 : closeIdx + 5
}

/** Rewrites unambiguous `@Name` tokens outside code spans into Feishu/Lark native `<at>` tags. */
export function formatLarkNativeMentions(
  text: string,
  actors: readonly LarkChatActor[],
  options: { selfOpenId?: string; selfAppId?: string } = {}
): FormattedLarkMentions {
  if (!text.includes('@') || actors.length === 0) {
    return { text, hasMentions: false, mentionedOpenIds: [] }
  }
  const candidates = buildMentionCandidates(actors, options)
  if (candidates.length === 0) {
    return { text, hasMentions: false, mentionedOpenIds: [] }
  }
  const lowerText = text.toLowerCase()
  const mentioned = new Set<string>()
  const out: string[] = []
  let segmentStart = 0
  let i = 0

  while (i < text.length) {
    const fenceEnd = findFencedCodeBlockEnd(text, i)
    if (fenceEnd !== -1) {
      i = fenceEnd
      continue
    }
    if (text[i] === '`') {
      i = findInlineCodeSpanEnd(text, i)
      continue
    }
    const existingTagEnd = findExistingAtTagEnd(text, i)
    if (existingTagEnd !== -1) {
      i = existingTagEnd
      continue
    }
    if (text[i] !== '@') {
      i += 1
      continue
    }
    const prevChar = i > 0 ? text[i - 1]! : ''
    if (prevChar && (prevChar === '@' || ASCII_WORD_RE.test(prevChar))) {
      i += 1
      continue
    }
    let matched: MentionCandidate | null = null
    for (const candidate of candidates) {
      const nameStart = i + 1
      const nameEnd = nameStart + candidate.name.length
      if (nameEnd > text.length || !lowerText.startsWith(candidate.lowerName, nameStart)) {
        continue
      }
      if (
        candidate.endsWithAsciiWord &&
        nameEnd < text.length &&
        ASCII_WORD_RE.test(text[nameEnd]!)
      ) {
        continue
      }
      matched = candidate
      break
    }
    if (!matched) {
      i += 1
      continue
    }
    if (i > segmentStart) {
      out.push(text.slice(segmentStart, i))
    }
    out.push(`<at user_id="${escapeXml(matched.openId)}">${escapeXml(matched.name)}</at>`)
    mentioned.add(matched.openId)
    i += 1 + matched.name.length
    segmentStart = i
  }

  if (mentioned.size === 0) {
    return { text, hasMentions: false, mentionedOpenIds: [] }
  }
  if (segmentStart < text.length) {
    out.push(text.slice(segmentStart))
  }
  return { text: out.join(''), hasMentions: true, mentionedOpenIds: [...mentioned] }
}

function serializedTextByteLength(text: string): number {
  return Buffer.byteLength(JSON.stringify({ text }), 'utf-8')
}

function truncatePreservingAtTags(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf-8')
  if (buf.length <= maxBytes) {
    return text
  }
  let endBytes = maxBytes
  while (endBytes > 0 && (buf[endBytes]! & 0xc0) === 0x80) {
    endBytes -= 1
  }
  let cutChars = buf.subarray(0, endBytes).toString('utf-8').length
  for (const match of text.matchAll(AT_TAG_RE)) {
    const start = match.index ?? 0
    const end = start + match[0].length
    if (cutChars > start && cutChars < end) {
      cutChars = start
      break
    }
  }
  return `${text.slice(0, cutChars).trimEnd()}…`
}

/** Keeps a native-mention text reply under 24 KB, preserving `<at>` tags and attaching `reply.md` when oversized. */
export function prepareMentionTextDelivery(input: {
  originalMarkdown: string
  formattedText: string
}): LarkMentionTextDelivery {
  if (serializedTextByteLength(input.formattedText) <= LARK_MENTION_TEXT_MAX_BYTES) {
    return { mode: 'text', text: input.formattedText }
  }
  const notice = '\n\n(Full response attached as reply.md.)'
  const allTags = [...new Set(input.formattedText.match(AT_TAG_RE) ?? [])]
  const buildPreview = (budget: number): string => {
    const clipped = truncatePreservingAtTags(input.formattedText, budget)
    const missing = allTags.filter((tag) => !clipped.includes(tag))
    const prefix = missing.length > 0 ? `${missing.join(' ')}\n\n` : ''
    return `${prefix}${clipped}${notice}`
  }
  let budget = Math.max(1024, LARK_MENTION_TEXT_MAX_BYTES - 2048)
  let previewText = buildPreview(budget)
  while (serializedTextByteLength(previewText) > LARK_MENTION_TEXT_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
    previewText = buildPreview(budget)
  }
  return {
    mode: 'file_upload',
    previewText,
    fileName: 'reply.md',
    fileBytes: Buffer.from(input.originalMarkdown, 'utf-8')
  }
}
