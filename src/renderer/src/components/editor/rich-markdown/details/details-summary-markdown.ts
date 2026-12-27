import {
  decodeHtmlEntities as decodeSerializedEntities,
  encodeHtmlEntities,
  type AnyExtension,
  type JSONContent,
  type MarkdownToken
} from '@tiptap/core'
import { DetailsSummary } from '@tiptap/extension-details'
import { replaceInlineCodeSpans } from '#shared/markdown/markdown-inline-code-spans'
import { decodeHtmlTextCharacterReferences } from '../../markdown/source-scanning/html-character-reference-decoder'
import { guardMarkdownDirectiveTokenizer } from '../../markdown/source-scanning/markdown-directive-tokenizer'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeEdgeSpaces } from '../schema/rich-markdown-prose-entities'
import { escapeDetailsHtml } from './details-markdown-html'

type InlineLexer = (markdown: string) => MarkdownToken[]

// Orca writes a backslash only before these; before anything else it is part of the title.
const ESCAPE_OR_BACKSLASH = /\\([\\`*_[\]~()])|\\/g
// GitHub shows `__init__.py` as typed, and Orca writes these marks only as `**`, `*` and `~~`.
const LITERAL_DELIMITERS = new Map([
  ['strong', '__'],
  ['em', '_'],
  ['del', '~']
])
// Marked is quadratic on hostile emphasis; a longer title keeps its references.
const MAX_PLAIN_TITLE_LENGTH = 2_000

/** Holds every reference in a form the editor's lexer leaves alone; one name also stays whole at the end of a bare URL. */
function holdReferences(html: string): string {
  return html.replace(
    /&(#?)([a-z\d]+);/gi,
    (_reference, hash, name) => `&ref${hash ? 'c' : 'n'}${name};`
  )
}

function decodeHeldReferences(text: string): string {
  return text.replace(/&(?:amp;)?ref([cn])([a-z\d]+);/gi, (_held, kind, name) =>
    decodeHtmlTextCharacterReferences(`&${kind === 'c' ? '#' : ''}${name};`)
  )
}

function decodeSummaryToken(token: MarkdownToken): MarkdownToken {
  const decoded = { ...token }
  for (const key of ['text', 'href', 'title', 'latex']) {
    if (typeof token[key] === 'string') {
      decoded[key] = decodeHeldReferences(token[key])
    }
  }
  if (token.type === 'text' || token.type === 'escape') {
    // Tiptap decodes text tokens once more.
    decoded.text = encodeHtmlEntities(decoded.text ?? '')
  }
  return decoded
}

function toSummaryTokens(tokens: MarkdownToken[]): MarkdownToken[] {
  return tokens.flatMap((token) => {
    const decoded = decodeSummaryToken(token)
    if (!token.tokens) {
      return [decoded]
    }
    const inner = toSummaryTokens(token.tokens)
    const raw = token.raw ?? ''
    const delimiter = LITERAL_DELIMITERS.get(token.type ?? '')
    if (delimiter && raw.startsWith(delimiter) && !raw.startsWith('~~')) {
      const text = { type: 'text', raw: delimiter, text: delimiter }
      return [text, ...inner, text]
    }
    return [{ ...decoded, tokens: inner }]
  })
}

/** Decodes entities after lexing, so an escaped character never reads as a tag or as Markdown. */
export function readDetailsSummary(html: string, lexInline: InlineLexer): MarkdownToken[] {
  const markdown = html
    .trim()
    .replaceAll('&quot;', '"')
    .replace(ESCAPE_OR_BACKSLASH, (match, escaped?: string) => (escaped ? match : '&#92;'))
  return toSummaryTokens(lexInline(holdReferences(markdown)))
}

function describeTokens(tokens: MarkdownToken[], marks = ''): string {
  return tokens
    .map(({ type, raw, text, href, title, tokens: inner }) => {
      if (inner) {
        return describeTokens(inner, `${marks}${type} ${href ?? ''} ${title ?? ''} `)
      }
      return type === 'text' || type === 'escape'
        ? Array.from(text ?? '', (char) => marks + char).join('\n')
        : `${marks}${raw}`
    })
    .join('\n')
}

function toSummaryHtml(markdown: string, writeLiteral: (char: string) => string): string {
  return replaceInlineCodeSpans(
    markdown,
    (_code, span) => escapeDetailsHtml(span),
    (text) =>
      escapeDetailsHtml(decodeSerializedEntities(text)).replace(
        /\\([\\`*_[\]~])/g,
        (_escape, char: string) => writeLiteral(char)
      )
  )
}

function withoutBareUrlLink(node: JSONContent): JSONContent {
  return {
    ...node,
    marks: node.marks?.filter(
      ({ type, attrs }) =>
        type !== 'link' || !['', 'mailto:', 'http://'].some((p) => p + node.text === attrs?.href)
    )
  }
}

/** GitHub shows a title's backslashes, so a character Orca would read as syntax is a reference. */
function renderDetailsSummary(
  content: JSONContent[],
  renderInline: (content: JSONContent[]) => string,
  lexInline: InlineLexer
): string {
  const exact = toSummaryHtml(renderInline(content), (char) => `&#${char.charCodeAt(0)};`)
  const plain = toSummaryHtml(renderInline(content.map(withoutBareUrlLink)), (char) => char)
  const describe = (html: string): string => describeTokens(readDetailsSummary(html, lexInline))
  const readsTheSame =
    plain === exact ||
    (plain.length <= MAX_PLAIN_TITLE_LENGTH && describe(plain) === describe(exact))
  return readsTheSame ? plain : exact
}

export function createDetailsSummaryExtension(codec: RichMarkdownEditorCodec): AnyExtension {
  return DetailsSummary.extend({
    markdownTokenizer: guardMarkdownDirectiveTokenizer(
      DetailsSummary.config.markdownTokenizer,
      'detailsSummary'
    ),
    // parseInline emits images/math; upstream’s text-only summary becomes invalid and crashes when the first edit rebuilds it.
    content: 'inline*',
    renderMarkdown: (node, helpers) => {
      const title = renderDetailsSummary(
        node.content ?? [],
        (content) => helpers.renderChildren(content),
        (text) => new codec.marked.Lexer().inlineTokens(text)
      )
      return `<summary>${encodeEdgeSpaces(title)}</summary>`
    }
  })
}
