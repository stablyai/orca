import {
  createMarkdownTokenizerStartCursor,
  getMarkdownTokenizerStartMarker
} from '../../markdown/source-scanning/markdown-tokenizer-start'
import {
  Hooks,
  Lexer,
  Marked,
  Parser,
  Renderer,
  TextRenderer,
  Tokenizer,
  getDefaults,
  type MarkedOptions,
  type Token,
  type Tokens,
  type TokensList,
  marked
} from 'marked'
import { ORDERED_LIST_MARKER_PATTERN } from '../lists/rich-markdown-ordered-list-lines'
import { decodeProseEntities } from '../schema/rich-markdown-prose-entities'
import { findProseUrlEnd } from '../../../../../../shared/text/prose-url-boundary'

// Same item start Tiptap's ordered list accepts, so every list it built can be re-read here.
const TIPTAP_LIST_ITEM = new RegExp(`^(\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)])(\\s+)`)

function expandColumns(text: string, startColumn = 0): number {
  let column = startColumn
  for (const char of text) {
    column = char === '\t' ? column + 4 - (column % 4) : column + 1
  }
  return column
}

// Marked's rule: tabs expand to 4-column stops; a gap wider than 4 means marker + 1.
function getItemContentIndent(item: RegExpExecArray): number {
  const markerEnd = expandColumns(item[1])
  const contentStart = expandColumns(item[2], markerEnd)
  return contentStart - markerEnd > 4 ? markerEnd + 1 : contentStart
}

// Stop before shallower quote lines or Tiptap incorrectly nests the outer quote in the current list item.
function sliceBeforeOuterQuote(source: string): string {
  const lines = source.split('\n')
  let contentIndent = 0
  let outerQuoteLine = /^>/
  for (const [index, line] of lines.entries()) {
    const item = TIPTAP_LIST_ITEM.exec(line)
    const lineIndent = expandColumns(/^\s*/.exec(line)?.[0] ?? '')
    if (item && (index === 0 || lineIndent < contentIndent)) {
      contentIndent = getItemContentIndent(item)
      outerQuoteLine = new RegExp(`^ {0,${Math.max(0, Math.min(3, contentIndent - 1))}}>`)
    } else if (index > 0 && outerQuoteLine.test(line)) {
      return lines.slice(0, index).join('\n')
    }
  }
  return source
}

// Inline HTML as rich-markdown-source-transport writes it; a URI-encoded body holds no `]`.
const INLINE_HTML_ENVELOPE = /\[(\[ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^\]]*\])\]/g
// Marked's link label, with backticks read as text and inline HTML envelopes as single items.
const INLINE_HTML_LINK_LABEL =
  /^\[(?:\[\[ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^\]]*\]\]|\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|[^[\]\\])*\]/

function isListToken(token: Tokens.Generic | undefined): token is Tokens.List {
  return token?.type === 'list' && Array.isArray(token.items)
}

// Tiptap splits mixed lists by reading `raw`, and takes a checkbox with no text on its line for a task.
const BARE_CHECKBOX_BULLET = /^\s*[-+*]\s+(?=\[[ xX]\][\r\n])/

// A paragraph ends at a blank line, or becomes a heading at an underline.
const PARAGRAPH_END = /\n(?:[ \t]*\n| {0,3}(=+|-+) *(?:\n+|$))/

type ParagraphEnd = { fromTail: number; headingFromTail?: number }

const { gfm: gfmBlockRules } = Lexer.rules.block
const LIST_INTERRUPTER = String.raw`(?:[*+-]|1[.)])[ \t]`
const requireListText = (rule: RegExp): RegExp =>
  new RegExp(rule.source.replace(LIST_INTERRUPTER, String.raw`${LIST_INTERRUPTER}+[^ \t\n]`))

// CommonMark: a bullet with only spaces after it starts a list, but cannot interrupt a paragraph.
const RICH_MARKDOWN_BLOCK_RULES = {
  ...gfmBlockRules,
  list: new RegExp(gfmBlockRules.list.source.replace(String.raw`[^\n]+?`, String.raw`[^\n]*?`)),
  paragraph: requireListText(gfmBlockRules.paragraph),
  blockquote: requireListText(gfmBlockRules.blockquote)
}

class RichMarkdownTokenizer extends Tokenizer {
  private paragraphEnd: ParagraphEnd | undefined

  /** Run one blockTokens call, whose sources are ever shorter suffixes of the same text. */
  withFreshParagraphEnd<T>(run: () => T): T {
    const outer = this.paragraphEnd
    this.paragraphEnd = undefined
    try {
      return run()
    } finally {
      this.paragraphEnd = outer
    }
  }

  // Marked scans ahead for an underline at every block; keep the paragraph end until it is passed.
  lheading(source: string): Tokens.Heading | undefined {
    if (!this.paragraphEnd || source.length <= this.paragraphEnd.fromTail) {
      const end = PARAGRAPH_END.exec(source)
      const fromTail = end ? source.length - end.index : 0
      this.paragraphEnd = {
        fromTail,
        ...(end?.[1] ? { headingFromTail: fromTail - end[0].length } : {})
      }
    }
    const { headingFromTail } = this.paragraphEnd
    return headingFromTail === undefined
      ? undefined
      : super.lheading(source.slice(0, source.length - headingFromTail))
  }

  // Marked v18 lazy quotes call list directly then read raw, bypassing Tiptap’s no-break-space list tokenizer.
  list(source: string): Tokens.List | undefined {
    const token = super.list(source)
    for (const item of token?.items ?? []) {
      item.raw = item.raw.replace(BARE_CHECKBOX_BULLET, '')
    }
    if (token || !TIPTAP_LIST_ITEM.test(source)) {
      return token
    }
    const listSource = sliceBeforeOuterQuote(source)
    for (const tokenize of this.options.extensions?.block ?? []) {
      const extended = tokenize.call({ lexer: this.lexer }, listSource, [])
      if (isListToken(extended)) {
        return extended
      }
    }
    return undefined
  }

  inlineText(source: string): Tokens.Text | undefined {
    const token = super.inlineText(source)
    if (token?.text.includes('&')) {
      token.text = decodeProseEntities(token.text)
    }
    return token
  }

  // Marked nests brackets in a link label one level deep, so the [[…]] envelope of inline HTML unlinked
  // it. Escaped outer brackets fit, and marked unescapes them before it lexes the link text.
  link(source: string): Tokens.Link | Tokens.Image | undefined {
    const token = super.link(source)
    const label = token ? undefined : INLINE_HTML_LINK_LABEL.exec(source)?.[0]
    if (!label?.includes('[[')) {
      return token
    }
    const escapedLabel = label.replace(INLINE_HTML_ENVELOPE, '\\[$1\\]')
    const escaped = super.link(escapedLabel + source.slice(label.length))
    const added = escapedLabel.length - label.length
    return escaped && { ...escaped, raw: source.slice(0, escaped.raw.length - added) }
  }

  // GFM ends a bare url only at whitespace; end it at CJK prose punctuation as chat does.
  url(source: string): Tokens.Link | undefined {
    const token = super.url(source)
    const end = token ? findProseUrlEnd(token.raw) : -1
    return end === -1 ? token : super.url(source.slice(0, end))
  }
}

export function createTiptapMarkedFacade(): typeof marked {
  const registry = new Marked()

  // Tiptap 3.22.5 parses via new instance.Lexer, so that constructor must retain the injected private registry.
  class RegistryLexer extends Lexer {
    private readonly registeredExtensions = this.options.extensions
    blockTokens(source: string, tokens?: TokensList, lastParagraphClipped?: boolean): TokensList
    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[]
    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[] {
      const { tokenizer } = this.options
      const run = () => this.blockTokensWithCursors(source, tokens, lastParagraphClipped)
      return tokenizer instanceof RichMarkdownTokenizer
        ? tokenizer.withFreshParagraphEnd(run)
        : run()
    }

    private blockTokensWithCursors(
      source: string,
      tokens?: Token[],
      lastParagraphClipped?: boolean
    ): Token[] {
      const previousExtensions = this.options.extensions
      const extensions = this.registeredExtensions
      if (!extensions?.startBlock) {
        return super.blockTokens(source, tokens, lastParagraphClipped)
      }
      const startBlock = extensions.startBlock
        .filter((start) => {
          const marker = getMarkdownTokenizerStartMarker(start)
          return !marker || source.includes(marker)
        })
        .map(createMarkdownTokenizerStartCursor)
      this.options.extensions = { ...extensions, startBlock }
      try {
        return super.blockTokens(source, tokens, lastParagraphClipped)
      } finally {
        this.options.extensions = previousExtensions
      }
    }

    constructor(options?: MarkedOptions) {
      super({
        ...registry.defaults,
        ...options,
        tokenizer: options?.tokenizer ?? registry.defaults.tokenizer ?? new RichMarkdownTokenizer(),
        extensions: registry.defaults.extensions
      })
      const { tokenizer, gfm } = this.options
      if (gfm && tokenizer) {
        tokenizer.rules = { ...tokenizer.rules, block: RICH_MARKDOWN_BLOCK_RULES }
      }
    }
  }

  const parser = (tokens: Token[], options?: MarkedOptions) => registry.parser(tokens, options)
  const lexer = (src: string, options?: MarkedOptions): TokensList =>
    new RegistryLexer(options).lex(src)
  const facade = new Proxy(marked, {
    apply: (_target, _thisArg, args: [src: string, options?: MarkedOptions | null]) =>
      registry.parse(...args),
    get: (target, property, receiver) => {
      switch (property) {
        case 'defaults':
          return registry.defaults
        case 'getDefaults':
          return getDefaults
        case 'Lexer':
          return RegistryLexer
        case 'Parser':
          return Parser
        case 'Renderer':
          return Renderer
        case 'TextRenderer':
          return TextRenderer
        case 'Tokenizer':
          return Tokenizer
        case 'Hooks':
          return Hooks
        case 'parse':
          return facade
        case 'parseInline':
          return registry.parseInline
        case 'parser':
          return parser
        case 'lexer':
          return lexer
        case 'walkTokens':
          return registry.walkTokens.bind(registry)
        case 'use':
          return (...extensions: Parameters<typeof registry.use>) => {
            registry.use(...extensions)
            return facade
          }
        case 'setOptions':
        case 'options':
          return (options: MarkedOptions) => {
            registry.setOptions(options)
            return facade
          }
        default:
          return Reflect.get(target, property, receiver)
      }
    }
  }) satisfies typeof marked

  return facade
}
