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
import type { Nodes } from 'mdast'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { findProseUrlEnd } from '../../../../../../shared/text/prose-url-boundary'

const emphasisParser = unified().use(remarkParse).use(remarkCjkFriendly).freeze()
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u
const BOLD_PUNCTUATION = /[\p{P}\p{S}]\*\*|\*\*[\p{P}\p{S}]/u

function cjkEmphasisSpans(source: string) {
  if (!source.includes('**') || !BOLD_PUNCTUATION.test(source) || !CJK.test(source)) {
    return undefined
  }
  const spans = new Map<number, { type: 'strong' | 'em'; end: number }>()
  // Walk every block: an inline run can start with a list, quote or heading marker
  // (for example inside italics), and Remark would then nest the emphasis below it.
  const visit = (node: Nodes) => {
    if (node.type === 'strong' || node.type === 'emphasis') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined && source[start] === '*') {
        spans.set(start, { type: node.type === 'strong' ? 'strong' : 'em', end })
      }
      return
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(emphasisParser.parse(source))
  return spans
}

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

class RichMarkdownTokenizer extends Tokenizer {
  emphasisSpans: ReturnType<typeof cjkEmphasisSpans>
  // Length of the unmasked inline run; Marked's masked copy can be shorter (escaped astral chars).
  emphasisSourceLength = 0

  emStrong(
    source: string,
    maskedSource: string,
    prevChar?: string
  ): Tokens.Em | Tokens.Strong | undefined {
    const start = this.emphasisSourceLength - source.length
    const span = this.emphasisSpans?.get(start)
    if (!span) {
      return super.emStrong(source, maskedSource, prevChar)
    }
    // Use preview's delimiter pairs but keep Marked's inline extensions inside the span.
    const raw = source.slice(0, span.end - start)
    const width = span.type === 'strong' ? 2 : 1
    const text = raw.slice(width, -width)
    return { type: span.type, raw, text, tokens: this.lexer.inlineTokens(text) }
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

    inlineTokens(source: string, tokens?: Token[]): Token[] {
      const tokenizer = this.options.tokenizer
      if (!(tokenizer instanceof RichMarkdownTokenizer)) {
        return super.inlineTokens(source, tokens)
      }
      const previous = tokenizer.emphasisSpans
      const previousLength = tokenizer.emphasisSourceLength
      tokenizer.emphasisSpans = cjkEmphasisSpans(source)
      tokenizer.emphasisSourceLength = source.length
      try {
        return super.inlineTokens(source, tokens)
      } finally {
        tokenizer.emphasisSpans = previous
        tokenizer.emphasisSourceLength = previousLength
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
