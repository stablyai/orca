import {
  decodeHtmlEntities,
  encodeHtmlEntities,
  type JSONContent,
  type MarkdownRendererHelpers,
  type MarkdownToken
} from '@tiptap/core'
import { prepareMarkdownCodeSpans } from '../document/rich-markdown-code-spans'
import {
  decodeProseEntities,
  encodeEdgeSpaces
} from '@/components/editor/rich-markdown/schema/rich-markdown-prose-entities'
import { escapeDetailsHtml } from './details-markdown-html'

// An unpaired tag in an editable summary came from a quoted example like &lt;div&gt;.
function preserveSummaryText(tokens: MarkdownToken[]): MarkdownToken[] {
  return tokens.map((token) => {
    if (token.type === 'html') {
      return { type: 'text', text: encodeHtmlEntities(token.raw ?? '') }
    }
    return token.tokens ? { ...token, tokens: preserveSummaryText(token.tokens) } : token
  })
}

export function readDetailsSummary(
  html: string,
  lex: (text: string) => MarkdownToken[]
): MarkdownToken[] {
  const title = decodeHtmlEntities(html.trim())
  const tokens = lex(title)
  // Tiptap emits paired HTML when marks overlap.
  if (/<\/\w/.test(title)) {
    return tokens
  }
  // Decode numeric characters only once and preserve quoted references like &amp;lt;.
  if (
    /&amp;#?[a-z\d]+;/i.test(html) &&
    tokens.every(({ type }) => type === 'text' || type === 'html')
  ) {
    const prose = html
      .trim()
      .replace(/&#(?:\d+|x[\da-f]+);/gi, (m) => encodeHtmlEntities(decodeHtmlEntities(m)))
    return [{ type: 'text', text: decodeProseEntities(prose) }]
  }
  return title.includes('<') ? preserveSummaryText(tokens) : tokens
}

const LITERAL: Record<string, string> = {
  '\\': '&bsol;',
  '`': '&grave;',
  '*': '&ast;',
  _: '&lowbar;',
  '[': '&lsqb;',
  ']': '&rsqb;'
}

// Named references are literal to Marked. Keep the existing writer for links, strike and math.
function renderPlainTitle(text: string): string | undefined {
  if (/\S@\S|~[^~]*~|\$[^$]*\$|:\/\/|www\.|<[a-z][\w+.-]*:/i.test(text)) {
    return
  }
  return encodeEdgeSpaces(
    escapeDetailsHtml(text).replace(
      /[`*[\]]|\\(?![a-z\d \t])|(?<![a-z\d])_|_(?![a-z\d])/gi,
      (marker) => LITERAL[marker]
    )
  )
}

function plainTitle(content: JSONContent[]): string | undefined {
  return content.length === 1 && content[0].type === 'text' && !content[0].marks?.length
    ? content[0].text
    : undefined
}

type SummarySource = { html: string; title: JSONContent[] | string }

// Source must follow the toggle without becoming part of document equality or clipboard JSON.
const sources = new WeakMap<object, SummarySource>()

// Resolved reference links and images lose their definition on save, so serialize them inline.
function hasReferenceLinkToken(tokens: readonly MarkdownToken[]): boolean {
  return tokens.some((token) => {
    if (
      (token.type === 'link' || token.type === 'image') &&
      typeof token.raw === 'string' &&
      token.raw.endsWith(']') &&
      (token.raw.startsWith('[') || token.raw.startsWith('!['))
    ) {
      return true
    }
    return Array.isArray(token.tokens) && hasReferenceLinkToken(token.tokens)
  })
}

export function summarySource(
  html: string | undefined,
  title: JSONContent[],
  tokens: readonly MarkdownToken[] = []
): object {
  const key = {}
  if (html !== undefined && !html.includes('<!--') && !hasReferenceLinkToken(tokens)) {
    // Use the same code fences as the prepared document without modifying the editable text.
    const original = plainTitle(title) ?? structuredClone(title)
    if (typeof original !== 'string') {
      prepareMarkdownCodeSpans({ content: original })
    }
    sources.set(key, { html, title: original })
  }
  return key
}

export function renderDetailsSummary(
  summary: JSONContent | undefined,
  helpers: MarkdownRendererHelpers
): string {
  const content = summary?.content ?? []
  const source = sources.get(summary?.attrs?.sourceKey)
  const text = plainTitle(content)
  if (text !== undefined) {
    if (text === source?.title) {
      return source.html
    }
    const literal = renderPlainTitle(text)
    if (literal !== undefined) {
      return literal
    }
  }
  const markdown = helpers.renderChildren(content)
  if (
    text === undefined &&
    source &&
    typeof source.title !== 'string' &&
    helpers.renderChildren(source.title) === markdown
  ) {
    return source.html
  }
  return encodeEdgeSpaces(escapeDetailsHtml(decodeHtmlEntities(markdown)))
}
