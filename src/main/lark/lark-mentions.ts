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
  resolvedTags: string[]
}

export type LarkMentionTextDelivery =
  | { mode: 'text'; text: string }
  | { mode: 'file_upload'; previewTexts: string[]; fileName: string; fileBytes: Buffer }

type MentionCandidate = {
  openId: string | null
  name: string
  lowerName: string
  endsWithAsciiWord: boolean
}

const XML_ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const BLOCKQUOTE_PREFIX_RE = /^(?: {0,3}> ?)*/
const escapeXml = (value: string): string => value.replace(/[&<>"]/g, (ch) => XML_ESCAPE[ch] ?? ch)

function buildMentionCandidates(
  actors: readonly LarkChatActor[],
  options: { selfOpenId?: string; selfAppId?: string }
): MentionCandidate[] {
  const byLowerName = new Map<string, { openId: string | null; name: string }>()
  for (const actor of actors) {
    if (
      !actor.openId ||
      actor.openId === options.selfOpenId ||
      (options.selfAppId && actor.appId === options.selfAppId)
    ) {
      continue
    }
    const name = actor.name.trim()
    if (!name || (name === actor.openId && actor.openId.startsWith('ou_'))) {
      continue
    }
    const key = name.toLowerCase()
    const existing = byLowerName.get(key)
    if (!existing) {
      byLowerName.set(key, { openId: actor.openId, name })
    } else if (existing.openId !== actor.openId) {
      // Keep ambiguous display names in matching order so a shorter prefix cannot steal them.
      byLowerName.set(key, { openId: null, name: existing.name })
    }
  }
  return [...byLowerName.entries()]
    .map(([lowerName, entry]) => ({
      openId: entry.openId,
      name: entry.name,
      lowerName,
      endsWithAsciiWord: ASCII_WORD_RE.test(entry.name.at(-1) ?? '')
    }))
    .sort((a, b) => b.name.length - a.name.length)
}

function countRun(text: string, start: number, ch: string, limit: number = text.length): number {
  let n = 0
  while (start + n < limit && text[start + n] === ch) {
    n += 1
  }
  return n
}

const lineContentStart = (text: string, start: number, limit: number): number => {
  const quoted = start + (BLOCKQUOTE_PREFIX_RE.exec(text.slice(start, limit))?.[0].length ?? 0)
  return quoted + Math.min(3, countRun(text, quoted, ' ', limit))
}

/** Returns end index of a fenced code block (including inside blockquotes) at `start`, or -1. */
function findFencedCodeBlockEnd(text: string, start: number): number {
  if (start > 0 && text[start - 1] !== '\n') {
    return -1
  }
  const firstLineEnd = text.indexOf('\n', start)
  const firstLimit = firstLineEnd === -1 ? text.length : firstLineEnd
  const pos = lineContentStart(text, start, firstLimit)
  const fenceChar = text[pos]
  if (fenceChar !== '`' && fenceChar !== '~') {
    return -1
  }
  const fenceLen = countRun(text, pos, fenceChar, firstLimit)
  if (fenceLen < 3 || (fenceChar === '`' && text.slice(pos + fenceLen, firstLimit).includes('`'))) {
    return -1
  }
  let cursor = firstLineEnd === -1 ? text.length : firstLineEnd + 1
  while (cursor < text.length) {
    const nextLineEnd = text.indexOf('\n', cursor)
    const endOfLine = nextLineEnd === -1 ? text.length : nextLineEnd
    const closePos = lineContentStart(text, cursor, endOfLine)
    const closeLen = countRun(text, closePos, fenceChar, endOfLine)
    if (closeLen >= fenceLen && /^[ \t\r]*$/.test(text.slice(closePos + closeLen, endOfLine))) {
      return nextLineEnd === -1 ? text.length : nextLineEnd + 1
    }
    cursor = nextLineEnd === -1 ? text.length : nextLineEnd + 1
  }
  return text.length
}

/** Returns end index of an inline code span starting at `start`, or the opening run end if unclosed. */
function findInlineCodeSpanEnd(text: string, start: number): number {
  const ticks = countRun(text, start, '`')
  let pos = start + ticks
  while (pos < text.length) {
    if (text[pos] !== '`') {
      pos += 1
      continue
    }
    const run = countRun(text, pos, '`')
    if (run === ticks) {
      return pos + run
    }
    pos += run
  }
  return start + ticks
}

/** Rewrites unambiguous `@Name` tokens outside code spans into Feishu/Lark native `<at>` tags. */
export function formatLarkNativeMentions(
  text: string,
  actors: readonly LarkChatActor[],
  options: { selfOpenId?: string; selfAppId?: string } = {}
): FormattedLarkMentions {
  if (!text.includes('@') || actors.length === 0) {
    return { text, hasMentions: false, mentionedOpenIds: [], resolvedTags: [] }
  }
  const candidates = buildMentionCandidates(actors, options)
  if (!candidates.some((c) => c.openId !== null)) {
    return { text, hasMentions: false, mentionedOpenIds: [], resolvedTags: [] }
  }
  const mentioned = new Set<string>()
  const resolvedTags = new Set<string>()
  const out: string[] = []
  let nextCloseAt = text.indexOf('</at>')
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
    if (text.startsWith('http://', i) || text.startsWith('https://', i)) {
      while (i < text.length && !/[\s<>"'()[\]]/.test(text[i]!)) {
        i += 1
      }
      continue
    }
    if (nextCloseAt !== -1 && text.startsWith('<at ', i)) {
      const openEnd = text.indexOf('>', i + 4)
      if (openEnd !== -1 && !text.slice(i + 4, openEnd).includes('\n')) {
        if (nextCloseAt <= openEnd) {
          nextCloseAt = text.indexOf('</at>', openEnd + 1)
        }
        if (nextCloseAt !== -1) {
          i = nextCloseAt + 5
          continue
        }
      }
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
      if (
        nameEnd > text.length ||
        text.slice(nameStart, nameEnd).toLowerCase() !== candidate.lowerName
      ) {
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
    if (matched.openId === null) {
      i += 1 + matched.name.length
      continue
    }
    if (i > segmentStart) {
      out.push(text.slice(segmentStart, i))
    }
    const tag = `<at user_id="${escapeXml(matched.openId)}">${escapeXml(matched.name)}</at>`
    out.push(tag)
    mentioned.add(matched.openId)
    resolvedTags.add(tag)
    i += 1 + matched.name.length
    segmentStart = i
  }

  if (mentioned.size === 0) {
    return { text, hasMentions: false, mentionedOpenIds: [], resolvedTags: [] }
  }
  if (segmentStart < text.length) {
    out.push(text.slice(segmentStart))
  }
  return {
    text: out.join(''),
    hasMentions: true,
    mentionedOpenIds: [...mentioned],
    resolvedTags: [...resolvedTags]
  }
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

function packTagsIntoChunks(tags: readonly string[]): string[] {
  const chunks: string[] = []
  let current = ''
  for (const tag of tags) {
    const next = current ? `${current} ${tag}` : tag
    if (current && serializedTextByteLength(next) > LARK_MENTION_TEXT_MAX_BYTES) {
      chunks.push(current)
      current = tag
    } else {
      current = next
    }
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

/** Keeps native-mention text replies under 24 KB, preserving validated `<at>` tags and attaching `reply.md`. */
export function prepareMentionTextDelivery(input: {
  originalMarkdown: string
  formattedText: string
  resolvedTags?: readonly string[]
}): LarkMentionTextDelivery {
  if (serializedTextByteLength(input.formattedText) <= LARK_MENTION_TEXT_MAX_BYTES) {
    return { mode: 'text', text: input.formattedText }
  }
  const notice = '\n\n(Full response attached as reply.md.)'
  const validatedTags = [
    ...new Set(input.resolvedTags ?? input.formattedText.match(AT_TAG_RE) ?? [])
  ]
  const buildPreview = (budget: number): string => {
    const clipped = truncatePreservingAtTags(input.formattedText, budget)
    const missing = validatedTags.filter((tag) => !clipped.includes(tag))
    const prefix = missing.length > 0 ? `${missing.join(' ')}\n\n` : ''
    return `${prefix}${clipped}${notice}`
  }
  let budget = Math.max(1024, LARK_MENTION_TEXT_MAX_BYTES - 2048)
  let previewText = buildPreview(budget)
  while (serializedTextByteLength(previewText) > LARK_MENTION_TEXT_MAX_BYTES && budget > 256) {
    budget = Math.floor(budget * 0.75)
    previewText = buildPreview(budget)
  }
  const previewTexts =
    serializedTextByteLength(previewText) <= LARK_MENTION_TEXT_MAX_BYTES
      ? [previewText]
      : [
          ...packTagsIntoChunks(validatedTags),
          `${truncatePreservingAtTags(input.formattedText, 2048)}${notice}`
        ]
  return {
    mode: 'file_upload',
    previewTexts,
    fileName: 'reply.md',
    fileBytes: Buffer.from(input.originalMarkdown, 'utf-8')
  }
}
