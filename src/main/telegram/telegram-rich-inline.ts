// Inline Markdown -> Telegram RichText parser (code spans, safe links, emphasis) and metrics.
import { replaceInlineCodeSpans } from '../../shared/markdown/markdown-inline-code-spans'
import { replaceInlineLinks } from './telegram-markdown-links'
import type { TelegramRichText } from './telegram-rich-types'

const SAFE_LINK_PROTOCOL = /^(?:https?:|tg:)/i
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

export type RichTextMeasureBudget = {
  textChars: number
  nodeCount: number
  maxDepth: number
  maxChars: number
  maxNodes: number
  maxDepthLimit: number
  exceeded: 'exceeds_char_limit' | 'exceeds_depth_limit' | null
}

/** Picks a sentinel starting with \uE000 (so link destinations stop at code spans) absent from raw. */
function makeUnusedSentinel(raw: string): string {
  if (!raw.includes('\uE000')) {
    return '\uE000'
  }
  let nonce = 1
  let candidate = `\uE000${nonce}:`
  while (raw.includes(candidate)) {
    nonce += 1
    candidate = `\uE000${nonce}:`
  }
  return candidate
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

function expandPlaceholders(text: string, placeholders: Placeholders): TelegramRichText[] {
  const { sentinel } = placeholders
  if (!text.includes(sentinel)) {
    return text ? [text] : []
  }
  const out: TelegramRichText[] = []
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
  const sentinel = makeUnusedSentinel(raw)
  const placeholders: Placeholders = { sentinel, codes: [], links: [] }
  const codeOnlyPlaceholders: Placeholders = { sentinel, codes: placeholders.codes, links: [] }
  let text = replaceInlineCodeSpans(raw, (code) => {
    const idx = placeholders.codes.length
    placeholders.codes.push({ type: 'code', text: code })
    return `${sentinel}C${idx}\uE001`
  })
  text = replaceInlineLinks(text, (label, url, rawUrl) => {
    if (!SAFE_LINK_PROTOCOL.test(url)) {
      return `${label} (${rawUrl})`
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

/** Walks RichText and aborts immediately once character, node, or depth budgets are exceeded. */
export function accumulateRichTextMetrics(
  node: TelegramRichText,
  budget: RichTextMeasureBudget,
  baseDepth: number
): void {
  if (budget.exceeded) {
    return
  }
  budget.nodeCount += 1
  if (budget.nodeCount > budget.maxNodes) {
    budget.exceeded = 'exceeds_char_limit'
    return
  }
  if (typeof node === 'string') {
    budget.textChars += node.length
    if (budget.textChars > budget.maxChars) {
      budget.exceeded = 'exceeds_char_limit'
    }
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      accumulateRichTextMetrics(child, budget, baseDepth)
      if (budget.exceeded) {
        return
      }
    }
    return
  }
  const nextDepth = baseDepth + 1
  if (nextDepth > budget.maxDepth) {
    budget.maxDepth = nextDepth
  }
  if (nextDepth > budget.maxDepthLimit) {
    budget.exceeded = 'exceeds_depth_limit'
    return
  }
  accumulateRichTextMetrics(node.text, budget, nextDepth)
}
