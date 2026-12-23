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
import { ORDERED_LIST_MARKER_PATTERN } from '@tiptap/extension-list'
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

function isListToken(token: Tokens.Generic | undefined): token is Tokens.List {
  return token?.type === 'list' && Array.isArray(token.items)
}

const CODE_LINK_PREFIX = /^\[([^\\`*_[\]~<>&$|\p{Cc}]*)(?=`)/u
const CODE_LINK_SUFFIX = /^([^\\`*_[\]~<>&$|\p{Cc}]*)\]\(([^\s<>\\[\]()`]+)\)/u
const CODE_WITH_PAIRED_BRACKETS = /^(?:[^\r\n[\]]|\[[^[\]\r\n]*\])+$/

class RichMarkdownTokenizer extends Tokenizer {
  inlineContext?: Token[] | null

  // Marked pairs runs of different widths inside link labels. Retry only plain text around one code span.
  link(source: string): Tokens.Link | Tokens.Image | undefined {
    const original = super.link(source)
    const context = this.inlineContext
    if (original || !context || source[0] !== '[' || this.lexer.state.inLink) {
      return original
    }
    const prefix = CODE_LINK_PREFIX.exec(source)
    if (!prefix) {
      return
    }
    const code = this.codespan(source.slice(prefix[0].length))
    if (!code?.text.includes('`') || !CODE_WITH_PAIRED_BRACKETS.test(code.raw)) {
      return
    }
    const suffix = CODE_LINK_SUFFIX.exec(source.slice(prefix[0].length + code.raw.length))
    if (!suffix || /&[#a-z]\w*;/i.test(suffix[2])) {
      return
    }

    // Tiptap moves whitespace at the edges of a label outside the link on save.
    if (/^\s/.test(prefix[1]) || /\s$/.test(suffix[1])) {
      return
    }

    const previous = context.at(-1)
    if (previous?.type === 'text') {
      const { raw } = previous
      const before = context.at(-2)
      // A failed image or the end of a bare URL can leave a bracket that looks like a new link.
      if (
        raw.endsWith('!') ||
        raw.lastIndexOf('![') > raw.lastIndexOf(']') ||
        (before?.type === 'link' && !before.raw.startsWith('[') && findProseUrlEnd(raw) === -1)
      ) {
        return
      }
    }

    const plain = (text: string): Tokens.Text => ({ type: 'text', raw: text, text })
    return {
      type: 'link',
      raw: prefix[0] + code.raw + suffix[0],
      href: suffix[2],
      title: null,
      text: prefix[1] + code.raw + suffix[1],
      tokens: [
        ...(prefix[1] ? [plain(prefix[1])] : []),
        code,
        ...(suffix[1] ? [plain(suffix[1])] : [])
      ]
    }
  }

  // Marked v18 lazy quotes call list directly then read raw, bypassing Tiptap’s no-break-space list tokenizer.
  list(source: string): Tokens.List | undefined {
    const token = super.list(source)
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

    inlineTokens(source: string, tokens: Token[] = []): Token[] {
      const parser = this.options.tokenizer
      if (!(parser instanceof RichMarkdownTokenizer)) {
        return super.inlineTokens(source, tokens)
      }
      // Nested labels have already been unescaped. Retrying those can invent a second link.
      const parent = parser.inlineContext
      parser.inlineContext = parent === undefined ? tokens : null
      try {
        return super.inlineTokens(source, tokens)
      } finally {
        parser.inlineContext = parent
      }
    }

    blockTokens(source: string, tokens?: TokensList, lastParagraphClipped?: boolean): TokensList
    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[]
    blockTokens(source: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[] {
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
