// Inline Markdown -> Telegram RichText parser (code spans, safe links, emphasis) and metrics.
import { replaceInlineCodeSpans } from '../../shared/markdown/markdown-inline-code-spans'
import type { TelegramRichText } from './telegram-rich-types'
import { replaceInlineLinks } from './telegram-markdown-links'

const SAFE_LINK_PROTOCOL = /^(?:https?:|tg:)/i
const PLACEHOLDER_RE = /\uE000([CL])(\d+)\uE001/g
const MAX_INLINE_PARSE_DEPTH = 12

// Global patterns scanned with cached next-match positions so unmatched tokens stay O(n).
const EMPHASIS_PATTERNS: readonly {
  re: RegExp
  kind: 'bold_italic' | 'bold' | 'strike' | 'italic'
  hasPrefix: boolean
}[] = [
  { re: /\*\*\*(?=[^\s*])([^*\n]+?)(?<=\S)\*\*\*/g, kind: 'bold_italic', hasPrefix: false },
  { re: /\*\*(?=[^\s*])((?:(?!\*\*).)+?)(?<=\S)\*\*/g, kind: 'bold', hasPrefix: false },
  { re: /~~(?=\S)((?:(?!~~).)+?)(?<=\S)~~/g, kind: 'strike', hasPrefix: false },
  { re: /(^|[\s(])\*(?=\S)([^*\n]+?)(?<=\S)\*(?=$|[\s).,!?:;])/g, kind: 'italic', hasPrefix: true },
  { re: /(^|[\s(])_(?=\S)([^_\n]+?)(?<=\S)_(?=$|[\s).,!?:;])/g, kind: 'italic', hasPrefix: true }
]

type EmphasisMatch = {
  start: number
  end: number
  prefixLen: number
  inner: string
  kind: 'bold_italic' | 'bold' | 'strike' | 'italic'
}

type Placeholders = {
  codes: TelegramRichText[]
  links: TelegramRichText[]
}

function nextEmphasisMatch(
  text: string,
  cursor: number,
  cache: (EmphasisMatch | null | undefined)[]
): EmphasisMatch | null {
  let best: EmphasisMatch | null = null
  for (let i = 0; i < EMPHASIS_PATTERNS.length; i += 1) {
    let hit = cache[i]
    if (hit === null) {
      continue
    }
    if (hit === undefined || hit.start < cursor) {
      const spec = EMPHASIS_PATTERNS[i]!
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
    if (!hit) {
      continue
    }
    const tokenPos = hit.start + hit.prefixLen
    const bestPos = best ? best.start + best.prefixLen : Infinity
    // Earliest token wins; on ties at the same start index, longer delimiter (bold_italic > bold > italic) wins.
    if (tokenPos < bestPos || (tokenPos === bestPos && hit.end > (best?.end ?? -1))) {
      best = hit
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

function expandPlaceholders(text: string, placeholders: Placeholders): TelegramRichText[] {
  if (!text.includes('\uE000')) {
    return text ? [text] : []
  }
  const out: TelegramRichText[] = []
  let last = 0
  PLACEHOLDER_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PLACEHOLDER_RE.exec(text)) !== null) {
    if (match.index > last) {
      out.push(text.slice(last, match.index))
    }
    const bucket = match[1] === 'C' ? placeholders.codes : placeholders.links
    const resolved = bucket[Number(match[2])]
    if (resolved !== undefined) {
      out.push(resolved)
    }
    last = match.index + match[0].length
  }
  if (last < text.length) {
    out.push(text.slice(last))
  }
  return out
}

function parseEmphasis(text: string, placeholders: Placeholders, depth: number): TelegramRichText {
  if (!text) {
    return ''
  }
  if (depth >= MAX_INLINE_PARSE_DEPTH) {
    return normalizeParts(expandPlaceholders(text, placeholders))
  }
  const parts: TelegramRichText[] = []
  const cache: (EmphasisMatch | null | undefined)[] = Array(EMPHASIS_PATTERNS.length)
  let cursor = 0
  while (cursor < text.length) {
    const match = nextEmphasisMatch(text, cursor, cache)
    if (!match) {
      parts.push(...expandPlaceholders(text.slice(cursor), placeholders))
      break
    }
    const tokenStart = match.start + match.prefixLen
    if (tokenStart > cursor) {
      parts.push(...expandPlaceholders(text.slice(cursor, tokenStart), placeholders))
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
  const placeholders: Placeholders = { codes: [], links: [] }
  let text = replaceInlineCodeSpans(raw, (code) => {
    const idx = placeholders.codes.length
    placeholders.codes.push({ type: 'code', text: code })
    return `\uE000C${idx}\uE001`
  })
  text = replaceInlineLinks(text, (label, url, rawUrl) => {
    if (!SAFE_LINK_PROTOCOL.test(url)) {
      return `${label} (${rawUrl})`
    }
    const idx = placeholders.links.length
    placeholders.links.push({
      type: 'url',
      text: parseEmphasis(label, placeholders, 1),
      url
    })
    return `\uE000L${idx}\uE001`
  })
  return parseEmphasis(text, placeholders, 0)
}

/** Counts UTF-16 characters and maximum formatting nesting depth inside a RichText tree. */
export function measureRichText(node: TelegramRichText): { chars: number; depth: number } {
  if (typeof node === 'string') {
    return { chars: node.length, depth: 0 }
  }
  if (Array.isArray(node)) {
    let chars = 0
    let depth = 0
    for (const child of node) {
      const m = measureRichText(child)
      chars += m.chars
      if (m.depth > depth) {
        depth = m.depth
      }
    }
    return { chars, depth }
  }
  const inner = measureRichText(node.text)
  return { chars: inner.chars, depth: inner.depth + 1 }
}
