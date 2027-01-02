import {
  createMarkdownTokenizerStartCursor,
  getMarkdownTokenizerStartMarker
} from '../../markdown/source-scanning/markdown-tokenizer-start'
import {
  findUsedDefinitions,
  normalizeReferenceLabel,
  type UsedReferenceDefinition
} from './rich-markdown-reference-definitions'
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
import {
  expandColumns,
  getItemContentIndent,
  ORDERED_LIST_MARKER_PATTERN
} from '../lists/rich-markdown-ordered-list-lines'
import { paragraphInlineTokens } from '../schema/rich-markdown-paragraph-tokens'
import { decodeProseEntities } from '../schema/rich-markdown-prose-entities'
import { findProseUrlEnd } from '#shared/text/prose-url-boundary'

// Same item start Tiptap's ordered list accepts, so every list it built can be re-read here.
const TIPTAP_LIST_ITEM = new RegExp(`^(\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)])(\\s+)`)

// Stop before shallower quote lines or Tiptap incorrectly nests the outer quote in the current list item.
function sliceBeforeOuterQuote(source: string): string {
  const lines = source.split('\n')
  let contentIndent = 0
  let outerQuoteLine = /^>/
  for (const [index, line] of lines.entries()) {
    const item = TIPTAP_LIST_ITEM.exec(line)
    const lineIndent = expandColumns(/^\s*/.exec(line)?.[0] ?? '')
    if (item && (index === 0 || lineIndent < contentIndent)) {
      contentIndent = getItemContentIndent(item[1], item[2])
      outerQuoteLine = new RegExp(`^ {0,${Math.max(0, Math.min(3, contentIndent - 1))}}>`)
    } else if (index > 0 && outerQuoteLine.test(line)) {
      return lines.slice(0, index).join('\n')
    }
  }
  return source
}

// Inline HTML as rich-markdown-source-transport writes it; a URI-encoded body holds no bracket.
const INLINE_HTML_ENVELOPE = /\[\[(ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^[\]]*)\]\]/g
const ESCAPED_INLINE_HTML_ENVELOPE =
  /\\\[\\\[(ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^[\]\\]*)\\\]\\\]/g
// Marked's link label, with backticks read as text and inline HTML envelopes as single items.
const INLINE_HTML_LINK_LABEL =
  /^\[(?:\[\[ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^\]]*\]\]|\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|[^[\]\\])*\]/

const INLINE_HTML_REFERENCE = new RegExp(
  `${INLINE_HTML_LINK_LABEL.source}(?:${INLINE_HTML_LINK_LABEL.source.slice(1)})?`
)

// Escaped brackets fit in a label marked would reject, and marked unescapes them before it lexes the link text.
function escapeInlineHtmlEnvelopes(label: string): string {
  return label.replace(INLINE_HTML_ENVELOPE, '\\[\\[$1\\]\\]')
}

type ReferenceDefinition = TokensList['links'][string]
type ReferenceDefinitions = ReadonlyMap<string, ReferenceDefinition>

const NO_DEFINITIONS: ReferenceDefinitions = new Map()
// Marked looks labels up by key, so a plain object would define `[constructor]`.
const NO_LINKS: TokensList['links'] = Object.freeze(Object.create(null))

const TRANSPORT_ENVELOPE = /\[\[ORCA_RICH_MD:[a-f0-9]{32}:/

function isListToken(token: Tokens.Generic | undefined): token is Tokens.List {
  return token?.type === 'list' && Array.isArray(token.items)
}

// The preview's email shape; its domain may not end in a digit, `-` or `_`, so react@18.2.0 is a package version.
const EMAIL_AUTOLINK = /^[-.\w+]+@([-\w]+(?:\.[-\w]+)+)/

function isEmailAutolink(source: string): boolean {
  const domain = EMAIL_AUTOLINK.exec(source)?.[1]
  return domain !== undefined && !/[-\d_]$/.test(domain)
}

// Tiptap splits mixed lists by reading `raw`, and takes a checkbox with no text on its line for a task.
const BARE_CHECKBOX_BULLET = /^\s*[-+*]\s+(?=\[[ xX]\][\r\n])/

// Tiptap forgets whether a blank line followed a task's first line, so RichMarkdownTaskItem reads the key added here.
const WRAPPED_TASK_LINE = /^[^\S\n]*[-+*][^\S\n]+\[[ xX]\][^\S\n]+\S.*(?=\n.*\S)/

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
  declare lexer: Lexer & { definitions: ReferenceDefinitions }
  private paragraphEnd: ParagraphEnd | undefined
  private readonly envelopePrefix: string
  private readonly targetEnvelope: RegExp
  private readonly urlBeforeEnvelope: RegExp

  constructor(private readonly transportKey: string) {
    super()
    this.envelopePrefix = `[[ORCA_RICH_MD:${transportKey}:`
    this.targetEnvelope = new RegExp(
      String.raw`\[\[ORCA_RICH_MD:${transportKey}:(inline-html|block-html|document-link):([^\]]*)\]\]`,
      'g'
    )
    this.urlBeforeEnvelope = new RegExp(
      String.raw`^(?:[hH][tT][tT][pP][sS]?:\/\/|[fF][tT][pP]:\/\/|www\.)[^\s<[]*(?:\[(?!\[ORCA_RICH_MD:${transportKey}:)[^\s<[]*)*`
    )
  }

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

  paragraph(source: string): Tokens.Paragraph | undefined {
    const token = super.paragraph(source)
    if (token?.tokens) {
      paragraphInlineTokens.add(token.tokens)
    }
    return token
  }

  // Marked v18 lazy quotes call list directly then read raw, bypassing Tiptap’s no-break-space list tokenizer.
  list(source: string): Tokens.List | undefined {
    const token = super.list(source)
    for (const item of token?.items ?? []) {
      item.raw = item.raw
        .replace(BARE_CHECKBOX_BULLET, '')
        .replace(WRAPPED_TASK_LINE, `$&${this.transportKey}`)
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

  // Marked nests brackets in a link label one level deep, so the [[…]] envelope of inline HTML unlinked it.
  link(source: string): Tokens.Link | Tokens.Image | undefined {
    // A `!` right before inline HTML or a doc link is text; an image would swallow the envelope as its alt.
    if (source.startsWith(`!${this.envelopePrefix}`)) {
      return undefined
    }
    const token = super.link(source)
    const label = token ? undefined : INLINE_HTML_LINK_LABEL.exec(source)?.[0]
    if (!label?.includes('[[')) {
      return token && this.withSourceTarget(token, source)
    }
    const escapedLabel = escapeInlineHtmlEnvelopes(label)
    const escaped = super.link(escapedLabel + source.slice(label.length))
    // Rich mode rejects a file whose `<…>` target is respelled, so the link stays text and saves as written.
    if (!escaped || TRANSPORT_ENVELOPE.test(`${escaped.href} ${escaped.title ?? ''}`)) {
      return undefined
    }
    const added = escapedLabel.length - label.length
    return { ...escaped, raw: source.slice(0, escaped.raw.length - added) }
  }

  // Definitions come from the whole document, so this ignores the links marked has read so far.
  reflink(source: string): Tokens.Link | Tokens.Image | Tokens.Text | undefined {
    if (source.startsWith(`!${this.envelopePrefix}`)) {
      return undefined
    }
    const { definitions } = this.lexer
    if (definitions.size === 0) {
      return super.reflink(source, NO_LINKS)
    }
    const label = INLINE_HTML_REFERENCE.exec(source)?.[0] ?? ''
    const escapedLabel = escapeInlineHtmlEnvelopes(label)
    const escaped = escapedLabel + source.slice(label.length)
    const { reflink, nolink } = this.rules.inline
    const match = reflink.exec(escaped) ?? nolink.exec(escaped)
    if (!match) {
      return undefined
    }
    const reference = match[2] || match[1]
    const definition = this.findDefinition(
      reference.replace(ESCAPED_INLINE_HTML_ENVELOPE, '[[$1]]')
    )
    if (!definition) {
      return super.reflink(source, NO_LINKS)
    }
    const key = reference.replace(/\s+/g, ' ').toLowerCase()
    const token = super.reflink(escaped, { [key]: definition })
    if (!token) {
      return undefined
    }
    // `label` may run into inline HTML that follows a shortcut; undo only the escapes inside the match.
    let added = 0
    for (const envelope of label.matchAll(INLINE_HTML_ENVELOPE)) {
      if (envelope.index + added < token.raw.length) {
        added += escapeInlineHtmlEnvelopes(envelope[0]).length - envelope[0].length
      }
    }
    return { ...token, raw: source.slice(0, token.raw.length - added) }
  }

  findDefinition(reference: string): ReferenceDefinition | undefined {
    return this.lexer.definitions.get(
      normalizeReferenceLabel(this.decodeEnvelopes(reference) ?? reference)
    )
  }

  // An envelope in a target was saved as the link's address; read the target from its source instead.
  private withSourceTarget(
    token: Tokens.Link | Tokens.Image,
    source: string
  ): Tokens.Link | Tokens.Image | undefined {
    if (!`${token.href} ${token.title ?? ''}`.includes(this.envelopePrefix)) {
      return token
    }
    const label = this.rules.inline.link.exec(source)?.[1] ?? ''
    const targetStart = token.raw.indexOf('[') + 1 + label.length
    const target = this.decodeEnvelopes(token.raw.slice(targetStart))
    if (target === undefined) {
      return undefined
    }
    const decoded = token.raw.slice(0, targetStart) + target
    const link = super.link(decoded)
    return link?.raw === decoded ? { ...link, raw: token.raw } : undefined
  }

  private decodeEnvelopes(source: string): string | undefined {
    const decoded = source.replace(this.targetEnvelope, (_, kind: string, body: string) =>
      kind === 'document-link' ? `[[${decodeURIComponent(body)}]]` : decodeURIComponent(body)
    )
    return decoded.includes(this.envelopePrefix) ? undefined : decoded
  }

  def(source: string): Tokens.Def | undefined {
    // A definition complete on its line leaves a title-like next line as text.
    const line = source.slice(0, source.indexOf('\n') + 1 || source.length)
    const token = super.def(line) ?? super.def(source)
    const raw = token?.raw ?? (/^ {0,3}\[/.test(line) ? line : '')
    if (!raw.includes(this.envelopePrefix)) {
      return token && { ...token, tag: token.tag.trim() }
    }
    const decoded = this.decodeEnvelopes(raw)
    const definition = decoded && super.def(decoded)
    return definition && definition.raw === decoded
      ? { ...definition, tag: definition.tag.trim(), raw }
      : undefined
  }

  autolink(source: string): Tokens.Link | undefined {
    const token = super.autolink(source)
    if (!token?.raw.includes(this.envelopePrefix)) {
      return token
    }
    const decoded = this.decodeEnvelopes(token.raw)
    const link = decoded && super.autolink(decoded)
    return link && link.raw === decoded ? { ...link, raw: token.raw } : undefined
  }

  // GFM ends a bare url at whitespace or `<`; end it at an envelope, and at CJK prose punctuation as chat does.
  url(source: string): Tokens.Link | undefined {
    const token = super.url(this.urlBeforeEnvelope.exec(source)?.[0] ?? source)
    if (token?.href.startsWith('mailto:') && !isEmailAutolink(source)) {
      return undefined
    }
    const end = token ? findProseUrlEnd(token.raw) : -1
    return end === -1 ? token : super.url(source.slice(0, end))
  }
}

export type TiptapMarkedFacade = {
  marked: typeof marked
  /** Tiptap lexes a mixed task list again while it reads tokens; that text needs the document's definitions. */
  scopeDefinitions: <T>(parse: () => T) => T
  /** Definitions of the document being parsed that `source` refers to. */
  definitionsUsedIn: (source: string) => UsedReferenceDefinition[]
}

export function createTiptapMarkedFacade(transportKey: string): TiptapMarkedFacade {
  const registry = new Marked()
  let activeParse: { definitions?: ReferenceDefinitions } | undefined

  // Tiptap 3.22.5 parses via new instance.Lexer, so that constructor must retain the injected private registry.
  class RegistryLexer extends Lexer {
    private readonly registeredExtensions = this.options.extensions
    private insideParagraph = false
    private collectingDefinitions = false
    private inlineSource = ''
    definitions = NO_DEFINITIONS

    // Tiptap's list and details tokenizers lex text at once, so read every link definition first.
    lex(source: string): TokensList {
      if (source.includes(']:')) {
        this.definitions = this.collectDefinitions(source)
      }
      if (activeParse) {
        activeParse.definitions ??= this.definitions
      }
      return super.lex(source)
    }

    lexNested(source: string, definitions: ReferenceDefinitions): TokensList {
      this.definitions = definitions
      return super.lex(source)
    }

    private collectDefinitions(source: string): ReferenceDefinitions {
      this.collectingDefinitions = true
      try {
        this.blockTokens(source.replace(/\r\n?/g, '\n'), [])
        return new Map(Object.entries(this.tokens.links))
      } finally {
        this.collectingDefinitions = false
        this.tokens.links = Object.create(null)
        this.inlineQueue = []
        this.state = { inLink: false, inRawBlock: false, top: true }
      }
    }

    inlineTokens(source: string, tokens: Token[] = []): Token[] {
      if (this.collectingDefinitions) {
        return tokens
      }
      const outer = this.insideParagraph
      // Emphasis and links lex their text into a list of their own.
      if (outer) {
        paragraphInlineTokens.add(tokens)
      }
      this.insideParagraph = paragraphInlineTokens.has(tokens)
      // Marked lists every link it knows on each call; `maskReferences` looks up only the labels used.
      const { links } = this.tokens
      this.tokens.links = NO_LINKS
      this.inlineSource = source
      try {
        return this.inlineTokensWithCursors(source, tokens)
      } finally {
        this.insideParagraph = outer
        this.tokens.links = links
      }
    }

    // Emphasis must not open or close inside a resolved reference.
    private maskReferences(masked: string): string {
      const { tokenizer } = this.options
      if (this.definitions.size === 0 || !(tokenizer instanceof RichMarkdownTokenizer)) {
        return masked
      }
      // Without their brackets, envelopes fit in a label; the same length keeps every offset.
      const source = this.inlineSource.replace(INLINE_HTML_ENVELOPE, '--$1--')
      let result = ''
      let end = 0
      for (const match of source.matchAll(tokenizer.rules.inline.reflinkSearch)) {
        const label = match[2] ?? match[3]
        const labelStart = match.index + match[0].lastIndexOf(`[${label}]`) + 1
        const reference = this.inlineSource.slice(labelStart, labelStart + label.length)
        if (tokenizer.findDefinition(reference)) {
          result += `${masked.slice(end, match.index)}[${'a'.repeat(match[0].length - 2)}]`
          end = match.index + match[0].length
        }
      }
      return result + masked.slice(end)
    }

    private inlineTokensWithCursors(source: string, tokens: Token[]): Token[] {
      const previous = this.options.extensions
      // Nested links and marks parse a new string, even when the parent has active cursors.
      const starts = this.registeredExtensions?.startInline
      const startInline =
        source.length > 4096
          ? starts?.map((start) => createMarkdownTokenizerStartCursor(start, source))
          : starts
      if (!previous || !startInline || startInline === previous.startInline) {
        return super.inlineTokens(source, tokens)
      }
      this.options.extensions = { ...previous, startInline }
      try {
        return super.inlineTokens(source, tokens)
      } finally {
        this.options.extensions = previous
      }
    }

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
        .map((start) => createMarkdownTokenizerStartCursor(start, source))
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
        tokenizer:
          options?.tokenizer ??
          registry.defaults.tokenizer ??
          new RichMarkdownTokenizer(transportKey),
        extensions: registry.defaults.extensions
      })
      this.tokens.links = Object.create(null)
      const hooks = new Hooks()
      hooks.emStrongMask = (masked) => this.maskReferences(masked)
      this.options.hooks = hooks
      const { tokenizer, gfm } = this.options
      if (gfm && tokenizer) {
        tokenizer.rules = { ...tokenizer.rules, block: RICH_MARKDOWN_BLOCK_RULES }
      }
    }
  }

  const parser = (tokens: Token[], options?: MarkedOptions) => registry.parser(tokens, options)
  const lexer = (src: string, options?: MarkedOptions): TokensList => {
    const instance = new RegistryLexer(options)
    return activeParse?.definitions
      ? instance.lexNested(src, activeParse.definitions)
      : instance.lex(src)
  }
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

  return {
    marked: facade,
    scopeDefinitions: (parse) => {
      const outer = activeParse
      activeParse = {}
      try {
        return parse()
      } finally {
        activeParse = outer
      }
    },
    definitionsUsedIn: (source) =>
      findUsedDefinitions(source, activeParse?.definitions ?? NO_DEFINITIONS)
  }
}
