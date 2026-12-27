import { codeToTokens, isSupportedLanguage } from '@pierre/highlights/core'
import darkPlus from '@pierre/highlights/themes/dark-plus'
import lightPlus from '@pierre/highlights/themes/light-plus'
import type { Element, ElementContent, Root } from 'hast'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isMarkdownCarouselLanguage } from '../../../../shared/markdown/markdown-carousel'
import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady
} from '../syntax-highlighting/pierre-highlights-loader'

export type MarkdownCodeSpan = {
  text: string
  style?: string
}

const PLAIN_LANGUAGES = new Set(['', 'plain', 'plaintext', 'text', 'txt'])
const CACHE_MAX_ENTRIES = 256
// Every token is a DOM node, so longer blocks stay plain: 8 KB adds about 14 ms to a preview render, 16 KB about 25 ms.
const MAX_HIGHLIGHTED_BLOCK_LENGTH = 8192
const MAX_TOKENIZED_LINE_LENGTH = 20_000
const highlightCache = new BoundedMap<string, readonly MarkdownCodeSpan[]>({
  maxEntries: CACHE_MAX_ENTRIES
})

const DUAL_THEMES = { light: lightPlus, dark: darkPlus } as const

function buildTokenStyle(
  htmlStyle: Record<string, string> | undefined,
  styles: Map<Record<string, string>, string>
): string | undefined {
  if (!htmlStyle) {
    return undefined
  }
  const cached = styles.get(htmlStyle)
  if (cached) {
    return cached
  }
  const light = htmlStyle.color
  const dark = htmlStyle['--hls-dark']
  if (!light && !dark) {
    return undefined
  }
  const parts: string[] = []
  if (light) {
    parts.push(`--orca-hl-light:${light}`)
  }
  if (dark) {
    parts.push(`--orca-hl-dark:${dark}`)
  }
  if (htmlStyle['font-style']) {
    parts.push(`font-style:${htmlStyle['font-style']}`)
  }
  if (htmlStyle['font-weight']) {
    parts.push(`font-weight:${htmlStyle['font-weight']}`)
  }
  const style = parts.join(';')
  styles.set(htmlStyle, style)
  return style
}

function normalizeLanguage(language: string | null | undefined): string | null {
  if (!language) {
    return null
  }
  const trimmed = language.trim().toLowerCase()
  const normalized = trimmed === 'ets' || trimmed === 'arkts' ? 'typescript' : trimmed
  if (
    PLAIN_LANGUAGES.has(normalized) ||
    // Why: ansi tokens drop escape bytes, so spans cannot be sliced from the source.
    normalized === 'ansi' ||
    isMarkdownCarouselLanguage(normalized) ||
    !isSupportedLanguage(normalized)
  ) {
    return null
  }
  return normalized
}

/** Highlight code synchronously with @pierre/highlights into dual-theme spans matching code's exact UTF-16 length. */
export function highlightMarkdownCodeSpans(
  language: string | null | undefined,
  code: string
): readonly MarkdownCodeSpan[] | null {
  const lang = normalizeLanguage(language)
  if (!lang || !code || code.length > MAX_HIGHLIGHTED_BLOCK_LENGTH) {
    return null
  }
  if (!isPierreHighlightsReady()) {
    void ensurePierreHighlightsLoaded().catch(() => {})
    return null
  }
  const cacheKey = `${lang}\0${code}`
  const cached = highlightCache.get(cacheKey)
  if (cached) {
    return cached
  }

  let spans: MarkdownCodeSpan[]
  try {
    const sanitized = code.replace(/\r(?!\n)/g, ' ')
    const { tokens } = codeToTokens(sanitized, {
      lang,
      themes: DUAL_THEMES,
      tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
    })
    // Pierre reuses theme style objects across tokens in a block.
    const styles = new Map<Record<string, string>, string>()
    spans = []
    let cursor = 0
    for (let lineIndex = 0; lineIndex < tokens.length; lineIndex += 1) {
      if (lineIndex > 0) {
        const newline = code.startsWith('\r\n', cursor) ? '\r\n' : '\n'
        spans.push({ text: newline })
        cursor += newline.length
      }
      const lineTokens = tokens[lineIndex]!
      for (const token of lineTokens) {
        const text = code.slice(cursor, cursor + token.content.length)
        cursor += text.length
        const style = buildTokenStyle(token.htmlStyle, styles)
        spans.push(style ? { text, style } : { text })
      }
    }
    if (cursor < code.length) {
      spans.push({ text: code.slice(cursor) })
    }
  } catch {
    return null
  }

  highlightCache.set(cacheKey, spans)
  return spans
}

function extractLanguageFromCodeElement(element: Element): string | null {
  const className: unknown = element.properties?.className
  const classes = Array.isArray(className)
    ? className.map(String)
    : typeof className === 'string'
      ? className.split(/\s+/)
      : []
  for (const token of classes) {
    if (token.startsWith('language-')) {
      return token.slice('language-'.length)
    }
  }
  return null
}

function collectText(nodes: readonly ElementContent[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text') {
      out += node.value
    } else if (node.type === 'element') {
      out += collectText(node.children)
    }
  }
  return out
}

function visitPreCode(node: Root | Element): void {
  for (const child of node.children) {
    if (child.type !== 'element') {
      continue
    }
    if (child.tagName === 'pre') {
      const codeEl = child.children.find(
        (entry): entry is Element => entry.type === 'element' && entry.tagName === 'code'
      )
      if (codeEl) {
        const lang = extractLanguageFromCodeElement(codeEl)
        // Why: preview renders mermaid fences as diagrams from the code's raw text children.
        if (lang?.toLowerCase() === 'mermaid') {
          continue
        }
        const text = collectText(codeEl.children)
        const spans = highlightMarkdownCodeSpans(lang, text)
        if (spans) {
          codeEl.children = spans.map((span): ElementContent =>
            span.style
              ? {
                  type: 'element',
                  tagName: 'span',
                  properties: { className: ['orca-hl'], style: span.style },
                  children: [{ type: 'text', value: span.text }]
                }
              : { type: 'text', value: span.text }
          )
        }
      }
      continue
    }
    visitPreCode(child)
  }
}

export function rehypePierreHighlight() {
  return (tree: Root): void => {
    visitPreCode(tree)
  }
}
