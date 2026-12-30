import { codeToTokens, isSupportedLanguage } from '@pierre/highlights/core'
import darkPlus from '@pierre/highlights/themes/dark-plus'
import lightPlus from '@pierre/highlights/themes/light-plus'
import type { Element, ElementContent, Root } from 'hast'
import { BoundedMap } from '#shared/collections/bounded-map'
import { isMarkdownCarouselLanguage } from '#shared/markdown/markdown-carousel'
import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import {
  getLoadedPluginCodeBlockGrammar,
  loadPluginCodeBlockSyntax,
  resolvePluginCodeBlockLanguage,
  subscribePluginCodeBlockSyntaxChanges,
  tokenizePluginCodeBlockDualTheme
} from '@/lib/syntax-highlighting/plugin-code-block-syntax'
import { isChromiumAccessibilityActive } from './chromium-accessibility-state'

export type MarkdownCodeSpan = {
  text: string
  style?: string
}

export type MarkdownCodeStyleSpec = {
  readonly id: number
  readonly light: string | undefined
  readonly dark: string | undefined
}

/**
 * Compact CSR (Compressed Sparse Row) line-indexed token runs for viewport-windowed highlighting.
 * Uses flat typed arrays so large code blocks retain minimal memory and zero per-token JS objects.
 */
export type HighlightedMarkdownCodeIndex = {
  readonly lineCount: number
  /** UTF-16 start offset of each line in `code` (length = lineCount). */
  readonly lineStarts: Int32Array
  /** Start index into runStarts/runEnds/runStyleIds for each line (length = lineCount + 1). */
  readonly lineRunOffsets: Int32Array
  readonly runStarts: Int32Array
  readonly runEnds: Int32Array
  readonly runStyleIds: Uint16Array
}

const PLAIN_LANGUAGES = new Set(['', 'plain', 'plaintext', 'text', 'txt'])
const SPAN_CACHE_MAX_ENTRIES = 256
const SPAN_CACHE_MAX_CODE_LENGTH = 32_768
// Fallback DOM-span highlighting creates one <span> per token; cap it when CSS.highlights is unavailable.
export const MAX_DOM_SPAN_HIGHLIGHT_LENGTH = 8_192
// Retain >64 blocks across virtualized large-preview remounts while maxBytes caps total memory.
const INDEX_CACHE_MAX_ENTRIES = 256
const INDEX_CACHE_MAX_BYTES = 16 * 1024 * 1024
const INDEX_CACHE_MAX_CODE_LENGTH = 2 * 1024 * 1024
const MAX_TOKENIZED_LINE_LENGTH = 20_000

const spanHighlightCache = new BoundedMap<string, readonly MarkdownCodeSpan[]>({
  maxEntries: SPAN_CACHE_MAX_ENTRIES
})

function estimateIndexBytes(index: HighlightedMarkdownCodeIndex, key: string): number {
  return (
    key.length * 2 +
    index.lineStarts.byteLength +
    index.lineRunOffsets.byteLength +
    index.runStarts.byteLength +
    index.runEnds.byteLength +
    index.runStyleIds.byteLength
  )
}

const indexHighlightCache = new BoundedMap<string, HighlightedMarkdownCodeIndex>({
  maxEntries: INDEX_CACHE_MAX_ENTRIES,
  maxBytes: INDEX_CACHE_MAX_BYTES,
  sizeOf: estimateIndexBytes
})

const DUAL_THEMES = { light: lightPlus, dark: darkPlus } as const

let pluginCacheInvalidationSubscribed = false

function ensurePluginCacheInvalidationSubscribed(): void {
  if (pluginCacheInvalidationSubscribed) {
    return
  }
  pluginCacheInvalidationSubscribed = true
  subscribePluginCodeBlockSyntaxChanges((reason) => {
    if (reason !== 'catalog') {
      return
    }
    spanHighlightCache.clear()
    indexHighlightCache.clear()
  })
}

const styleSpecs: MarkdownCodeStyleSpec[] = []
const styleIdByKey = new Map<string, number>()

export function getMarkdownCodeStyleSpec(id: number): MarkdownCodeStyleSpec | undefined {
  return styleSpecs[id]
}

function internStyleId(
  htmlStyle: Record<string, string> | undefined,
  localCache: Map<Record<string, string>, number>
): number {
  if (!htmlStyle) {
    return -1
  }
  const cached = localCache.get(htmlStyle)
  if (cached !== undefined) {
    return cached
  }
  const light = htmlStyle.color
  const dark = htmlStyle['--hls-dark']
  if (!light && !dark) {
    localCache.set(htmlStyle, -1)
    return -1
  }
  const key = `${light ?? ''}\0${dark ?? ''}`
  let id = styleIdByKey.get(key)
  if (id === undefined) {
    id = styleSpecs.length
    styleIdByKey.set(key, id)
    styleSpecs.push({ id, light, dark })
  }
  localCache.set(htmlStyle, id)
  return id
}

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

export function normalizeMarkdownHighlightLanguage(
  language: string | null | undefined
): string | null {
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
    (!isSupportedLanguage(normalized) && !resolvePluginCodeBlockLanguage(normalized))
  ) {
    return null
  }
  return normalized
}

type DualThemeLineToken = {
  readonly content: string
  readonly htmlStyle?: Record<string, string>
}

function tokenizeMarkdownDualTheme(
  lang: string,
  code: string
): { tokens: readonly (readonly DualThemeLineToken[])[]; revision: string } | null {
  ensurePluginCacheInvalidationSubscribed()
  if (isSupportedLanguage(lang)) {
    if (!isPierreHighlightsReady()) {
      void ensurePierreHighlightsLoaded().catch(() => {})
      return null
    }
    const sanitized = code.replace(/\r(?!\n)/g, ' ')
    const { tokens } = codeToTokens(sanitized, {
      lang,
      themes: DUAL_THEMES,
      tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH
    })
    return { tokens, revision: '' }
  }
  const loaded = getLoadedPluginCodeBlockGrammar(lang)
  if (!loaded) {
    void loadPluginCodeBlockSyntax(lang).catch(() => {})
    return null
  }
  return {
    tokens: tokenizePluginCodeBlockDualTheme(loaded.grammar, code, DUAL_THEMES),
    revision: loaded.revision
  }
}

function isWhitespaceOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    if (ch !== 32 && ch !== 9 && ch !== 13 && ch !== 10) {
      return false
    }
  }
  return true
}

/** Check whether CSS Custom Highlight API is available and cheap for zero-DOM-span code highlighting. */
export function supportsMarkdownCodeCssHighlights(): boolean {
  return (
    // Blink's accessibility pass is quadratic in highlight ranges per text node on every frame.
    !isChromiumAccessibilityActive() &&
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    Boolean(CSS.highlights) &&
    typeof Highlight === 'function' &&
    typeof StaticRange === 'function'
  )
}

/** Tokenize code into a compact line-indexed typed-array structure for viewport-windowed CSS highlights. */
export function highlightMarkdownCodeIndex(
  language: string | null | undefined,
  code: string
): HighlightedMarkdownCodeIndex | null {
  const lang = normalizeMarkdownHighlightLanguage(language)
  if (!lang || !code) {
    return null
  }
  const pluginGrammar = isSupportedLanguage(lang) ? null : getLoadedPluginCodeBlockGrammar(lang)
  if (isSupportedLanguage(lang) && !isPierreHighlightsReady()) {
    void ensurePierreHighlightsLoaded().catch(() => {})
    return null
  }
  if (!isSupportedLanguage(lang) && !pluginGrammar) {
    void loadPluginCodeBlockSyntax(lang).catch(() => {})
    return null
  }
  const cacheKey =
    code.length <= INDEX_CACHE_MAX_CODE_LENGTH
      ? `${lang}${pluginGrammar ? `@${pluginGrammar.revision}` : ''}\0${code}`
      : null
  if (cacheKey) {
    const cached = indexHighlightCache.get(cacheKey)
    if (cached) {
      return cached
    }
  }

  let result: HighlightedMarkdownCodeIndex
  try {
    const tokenized = tokenizeMarkdownDualTheme(lang, code)
    if (!tokenized) {
      return null
    }
    const { tokens } = tokenized
    const lineCount = tokens.length
    const lineStarts = new Int32Array(lineCount)
    const lineRunOffsets = new Int32Array(lineCount + 1)
    let estimatedRuns = 0
    for (let i = 0; i < lineCount; i += 1) {
      estimatedRuns += tokens[i]!.length
    }
    const rawStarts = new Int32Array(estimatedRuns)
    const rawEnds = new Int32Array(estimatedRuns)
    const rawStyleIds = new Uint16Array(estimatedRuns)
    const localStyles = new Map<Record<string, string>, number>()

    let cursor = 0
    let runCount = 0
    for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
      if (lineIndex > 0) {
        cursor += code.startsWith('\r\n', cursor) ? 2 : 1
      }
      lineStarts[lineIndex] = cursor
      lineRunOffsets[lineIndex] = runCount
      let canMergePrev = false
      const lineTokens = tokens[lineIndex]!
      for (let t = 0; t < lineTokens.length; t += 1) {
        const token = lineTokens[t]!
        const len = token.content.length
        const start = cursor
        const end = Math.min(code.length, start + len)
        cursor = end
        if (end <= start || isWhitespaceOnly(token.content)) {
          continue
        }
        const styleId = internStyleId(token.htmlStyle, localStyles)
        if (styleId < 0) {
          canMergePrev = false
          continue
        }
        // Merge consecutive runs on the same line that share a color when only whitespace separates them.
        if (canMergePrev && rawStyleIds[runCount - 1] === styleId) {
          rawEnds[runCount - 1] = end
        } else {
          rawStarts[runCount] = start
          rawEnds[runCount] = end
          rawStyleIds[runCount] = styleId
          runCount += 1
        }
        canMergePrev = true
      }
    }
    lineRunOffsets[lineCount] = runCount

    result = {
      lineCount,
      lineStarts,
      lineRunOffsets,
      runStarts: runCount === estimatedRuns ? rawStarts : rawStarts.slice(0, runCount),
      runEnds: runCount === estimatedRuns ? rawEnds : rawEnds.slice(0, runCount),
      runStyleIds: runCount === estimatedRuns ? rawStyleIds : rawStyleIds.slice(0, runCount)
    }
  } catch {
    return null
  }

  if (cacheKey) {
    indexHighlightCache.set(cacheKey, result)
  }
  return result
}

/** Highlight code synchronously with @pierre/highlights (or loaded syntax plugins) into dual-theme spans matching code's exact UTF-16 length. */
export function highlightMarkdownCodeSpans(
  language: string | null | undefined,
  code: string
): readonly MarkdownCodeSpan[] | null {
  const lang = normalizeMarkdownHighlightLanguage(language)
  if (!lang || !code) {
    return null
  }
  const pluginGrammar = isSupportedLanguage(lang) ? null : getLoadedPluginCodeBlockGrammar(lang)
  if (isSupportedLanguage(lang) && !isPierreHighlightsReady()) {
    void ensurePierreHighlightsLoaded().catch(() => {})
    return null
  }
  if (!isSupportedLanguage(lang) && !pluginGrammar) {
    void loadPluginCodeBlockSyntax(lang).catch(() => {})
    return null
  }
  const cacheKey =
    code.length <= SPAN_CACHE_MAX_CODE_LENGTH
      ? `${lang}${pluginGrammar ? `@${pluginGrammar.revision}` : ''}\0${code}`
      : null
  if (cacheKey) {
    const cached = spanHighlightCache.get(cacheKey)
    if (cached) {
      return cached
    }
  }

  let spans: MarkdownCodeSpan[]
  try {
    const tokenized = tokenizeMarkdownDualTheme(lang, code)
    if (!tokenized) {
      return null
    }
    const { tokens } = tokenized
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

  if (cacheKey) {
    spanHighlightCache.set(cacheKey, spans)
  }
  return spans
}

export function extractLanguageFromClassList(className: unknown): string | null {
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
        const lang = extractLanguageFromClassList(codeEl.properties?.className)
        if (lang?.toLowerCase() === 'mermaid') {
          continue
        }
        const text = collectText(codeEl.children)
        if (text.length > MAX_DOM_SPAN_HIGHLIGHT_LENGTH) {
          continue
        }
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
    // When CSS Custom Highlight API is supported, code blocks stay single text nodes and paint via CSS.highlights.
    if (supportsMarkdownCodeCssHighlights()) {
      return
    }
    visitPreCode(tree)
  }
}
