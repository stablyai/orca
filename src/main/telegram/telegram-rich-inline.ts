// Inline Markdown -> Telegram RichText parser (code spans, safe links, emphasis) and metrics.
import { replaceInlineCodeSpans } from '../../shared/markdown/markdown-inline-code-spans'
import { replaceInlineLinks } from '../../shared/markdown/markdown-inline-links'
import type { TelegramRichText } from './telegram-rich-types'

const SAFE_LINK_PROTOCOL = /^(?:https?:|mailto:|tg:)/i
const MAILTO_PREFIX = /^mailto:/i
const MAX_INLINE_PARSE_DEPTH = 12

// Global patterns scanned with cached next-match positions so unmatched tokens stay O(n).
// Sticky adjacentRe patterns match italic openers directly at `cursor` (e.g. **bold**_italic_) in O(1).
const EMPHASIS_PATTERNS: readonly {
  re: RegExp
  adjacentRe?: RegExp
  kind: 'bold_italic' | 'bold' | 'strike' | 'italic'
  hasPrefix: boolean
}[] = [
  { re: /\*\*\*(?=[^\s*])([^*\n]+?)(?<=\S)\*\*\*/g, kind: 'bold_italic', hasPrefix: false },
  { re: /\*\*(?=[^\s*])((?:(?!\*\*).)+?)(?<=\S)\*\*/g, kind: 'bold', hasPrefix: false },
  { re: /~~(?=\S)((?:(?!~~).)+?)(?<=\S)~~/g, kind: 'strike', hasPrefix: false },
  {
    re: /(^|[\s(])\*(?=\S)([^*\n]+?)(?<=\S)\*(?=$|[\s).,!?:;])/g,
    adjacentRe: /\*(?=\S)([^*\n]+?)(?<=\S)\*(?=$|[\s).,!?:;])/y,
    kind: 'italic',
    hasPrefix: true
  },
  {
    re: /(^|[\s(])_(?=\S)([^_\n]+?)(?<=\S)_(?=$|[\s).,!?:;])/g,
    adjacentRe: /_(?=\S)([^_\n]+?)(?<=\S)_(?=$|[\s).,!?:;])/y,
    kind: 'italic',
    hasPrefix: true
  }
]

type EmphasisMatch = {
  start: number
  end: number
  prefixLen: number
  inner: string
  kind: 'bold_italic' | 'bold' | 'strike' | 'italic'
}

type Placeholders = {
  sentinel: string
  codes: (TelegramRichText | undefined)[]
  links: (TelegramRichText | undefined)[]
}

/** Picks a short sentinel starting with \uE000 absent from raw in a single O(n) pass. */
function makeUnusedSentinel(raw: string): string {
  let idx = raw.indexOf('\uE000')
  if (idx === -1) {
    return '\uE000'
  }
  const seen = new Set<number>()
  const cap = raw.length + 1
  while (idx !== -1) {
    let j = idx + 1
    let tag = 0
    let digits = 0
    while (j < raw.length) {
      const code = raw.charCodeAt(j)
      if (code < 48 || code > 57) {
        break
      }
      digits += 1
      if (tag <= cap) {
        tag = tag * 10 + (code - 48)
      }
      j += 1
    }
    if (digits > 0 && raw[j] === ':' && tag >= 1 && tag <= cap) {
      seen.add(tag)
    }
    idx = raw.indexOf('\uE000', j)
  }
  let candidate = 1
  while (seen.has(candidate)) {
    candidate += 1
  }
  return `\uE000${candidate}:`
}

function nextEmphasisMatch(
  text: string,
  cursor: number,
  cache: (EmphasisMatch | null | undefined)[]
): EmphasisMatch | null {
  let best: EmphasisMatch | null = null
  const consider = (hit: EmphasisMatch): void => {
    const tokenPos = hit.start + hit.prefixLen
    const bestPos = best ? best.start + best.prefixLen : Infinity
    // Earliest token wins; on ties at the same start index, longer delimiter (bold_italic > bold > italic) wins.
    if (tokenPos < bestPos || (tokenPos === bestPos && hit.end > (best?.end ?? -1))) {
      best = hit
    }
  }
  for (let i = 0; i < EMPHASIS_PATTERNS.length; i += 1) {
    const spec = EMPHASIS_PATTERNS[i]!
    if (cursor > 0 && spec.adjacentRe) {
      spec.adjacentRe.lastIndex = cursor
      const adj = spec.adjacentRe.exec(text)
      if (adj) {
        consider({
          start: adj.index,
          end: adj.index + adj[0].length,
          prefixLen: 0,
          inner: adj[1] ?? '',
          kind: spec.kind
        })
        continue
      }
    }
    let hit = cache[i]
    if (hit === null) {
      continue
    }
    if (hit === undefined || hit.start < cursor) {
      spec.re.lastIndex = cursor
      const m = spec.re.exec(text)
      hit = m
        ? {
            start: m.index,
            end: m.index + m[0].length,
            prefixLen: spec.hasPrefix ? (m[1] ?? '').length : 0,
            inner: spec.hasPrefix ? (m[2] ?? '') : (m[1] ?? ''),
            kind: spec.kind
          }
        : null
      cache[i] = hit
    }
    if (hit) {
      consider(hit)
    }
  }
  return best
}

function normalizeParts(parts: TelegramRichText[]): TelegramRichText {
  const merged: TelegramRichText[] = []
  const append = (item: TelegramRichText): void => {
    if (Array.isArray(item)) {
      for (const child of item) {
        append(child)
      }
      return
    }
    if (item === '') {
      return
    }
    const prev = merged.at(-1)
    if (typeof item === 'string' && typeof prev === 'string') {
      merged[merged.length - 1] = `${prev}${item}`
      return
    }
    merged.push(item)
  }
  for (const part of parts) {
    append(part)
  }
  if (merged.length === 0) {
    return ''
  }
  return merged.length === 1 ? merged[0]! : merged
}

/** Appends placeholder-expanded segments directly to `out` without spreading large arrays. */
function appendExpandedPlaceholders(
  out: TelegramRichText[],
  text: string,
  placeholders: Placeholders
): void {
  const { sentinel } = placeholders
  if (!text.includes(sentinel)) {
    if (text) {
      out.push(text)
    }
    return
  }
  let pos = 0
  while (pos < text.length) {
    const start = text.indexOf(sentinel, pos)
    if (start === -1) {
      out.push(text.slice(pos))
      break
    }
    if (start > pos) {
      out.push(text.slice(pos, start))
    }
    const kindIdx = start + sentinel.length
    const kind = text[kindIdx]
    const end = text.indexOf('\uE001', kindIdx + 1)
    if ((kind !== 'C' && kind !== 'L') || end === -1) {
      out.push(text.slice(start, kindIdx))
      pos = kindIdx
      continue
    }
    const slot = Number(text.slice(kindIdx + 1, end))
    const bucket = kind === 'C' ? placeholders.codes : placeholders.links
    const resolved = Number.isInteger(slot) ? bucket[slot] : undefined
    if (resolved !== undefined) {
      // Single-use slot consumption enforces a strict tree (no shared DAG nodes).
      bucket[slot] = undefined
      out.push(resolved)
    }
    pos = end + 1
  }
}

function parseEmphasis(text: string, placeholders: Placeholders, depth: number): TelegramRichText {
  if (!text) {
    return ''
  }
  const parts: TelegramRichText[] = []
  if (depth >= MAX_INLINE_PARSE_DEPTH) {
    appendExpandedPlaceholders(parts, text, placeholders)
    return normalizeParts(parts)
  }
  const cache: (EmphasisMatch | null | undefined)[] = Array(EMPHASIS_PATTERNS.length)
  let cursor = 0
  while (cursor < text.length) {
    const match = nextEmphasisMatch(text, cursor, cache)
    if (!match) {
      appendExpandedPlaceholders(parts, text.slice(cursor), placeholders)
      break
    }
    const tokenStart = match.start + match.prefixLen
    if (tokenStart > cursor) {
      appendExpandedPlaceholders(parts, text.slice(cursor, tokenStart), placeholders)
    }
    const child = parseEmphasis(match.inner, placeholders, depth + 1)
    if (match.kind === 'bold_italic') {
      parts.push({ type: 'bold', text: { type: 'italic', text: child } })
    } else if (match.kind === 'bold') {
      parts.push({ type: 'bold', text: child })
    } else if (match.kind === 'strike') {
      parts.push({ type: 'strikethrough', text: child })
    } else {
      parts.push({ type: 'italic', text: child })
    }
    cursor = match.end
  }
  return normalizeParts(parts)
}

/** Converts inline Markdown (code spans, safe links, bold/italic/strikethrough) to Telegram RichText. */
export function parseInlineRichText(raw: string): TelegramRichText {
  if (!raw) {
    return ''
  }
  const sentinel = makeUnusedSentinel(raw)
  const placeholders: Placeholders = { sentinel, codes: [], links: [] }
  const codeOnlyPlaceholders: Placeholders = { sentinel, codes: placeholders.codes, links: [] }
  let text = replaceInlineCodeSpans(raw, (code) => {
    const idx = placeholders.codes.length
    placeholders.codes.push({ type: 'code', text: code })
    return `${sentinel}C${idx}\uE001`
  })
  text = replaceInlineLinks(text, (label, url) => {
    if (!SAFE_LINK_PROTOCOL.test(url)) {
      return label
    }
    if (MAILTO_PREFIX.test(url)) {
      const address = url.slice('mailto:'.length).trim()
      if (!address) {
        return label
      }
      const idx = placeholders.links.length
      placeholders.links.push({
        type: 'email_address',
        text: parseEmphasis(label, codeOnlyPlaceholders, 1),
        email_address: address
      })
      return `${sentinel}L${idx}\uE001`
    }
    const idx = placeholders.links.length
    // Link labels expand only code spans, never earlier link slots.
    placeholders.links.push({
      type: 'url',
      text: parseEmphasis(label, codeOnlyPlaceholders, 1),
      url
    })
    return `${sentinel}L${idx}\uE001`
  })
  return parseEmphasis(text, placeholders, 0)
}
