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
import {
  expandColumns,
  getItemContentIndent,
  ORDERED_LIST_MARKER_PATTERN
} from '../lists/rich-markdown-ordered-list-lines'
import { WRAPPED_TASK_LINE } from '../lists/rich-markdown-task-item'
import { decodeProseEntities } from '../schema/rich-markdown-prose-entities'
import { findProseUrlEnd } from '../../../../../../shared/text/prose-url-boundary'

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

// Inline HTML as rich-markdown-source-transport writes it; a URI-encoded body holds no `]`.
const INLINE_HTML_ENVELOPE = /\[(\[ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^\]]*\])\]/g
// Marked's link label, with backticks read as text and inline HTML envelopes as single items.
const INLINE_HTML_LINK_LABEL =
  /^\[(?:\[\[ORCA_RICH_MD:[a-f0-9]{32}:inline-html:[^\]]*\]\]|\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|[^[\]\\])*\]/

const TRANSPORT_ENVELOPE = /\[\[ORCA_RICH_MD:[a-f0-9]{32}:/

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

const TASK_MARKER = /^\s*[-+*]\s+\[[ xX]\]\s+/

// Tiptap would strip the indent that makes this code once the wrapped lines above it are gone.
const INDENTED_CODE_AFTER_BLANK = /^(?:[ \t]*\n)+(?: {4}| {0,3}\t)[ \t]*\S/

const countVisible = (source: string): number => source.replace(/\s/g, '').length

class RichMarkdownTokenizer extends Tokenizer {
  private paragraphEnd: ParagraphEnd | undefined
  private taskTextSearch: string | undefined
  private readonly envelopePrefix: string
  private readonly targetEnvelope: RegExp
  private readonly urlBeforeEnvelope: RegExp

  constructor(transportKey: string) {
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

  // In a mixed list Tiptap reads only the first line of `raw` as a task's text, so join its wrapped lines onto that line.
  private joinWrappedTaskText(raw: string): string {
    const [taskLine, ...nextLines] = raw.split('\n')
    // The end is searched per task, so searching again inside nested lists would double the work at each level.
    if (this.taskTextSearch !== undefined || !TASK_MARKER.test(taskLine) || !nextLines[0]?.trim()) {
      return raw
    }
    // Tiptap opens a numbered list here whatever its first number, as it does in a list of only tasks.
    if (TIPTAP_LIST_ITEM.test(nextLines[0])) {
      return raw
    }
    const taskText = taskLine.replace(TASK_MARKER, '')
    const wrap = RICH_MARKDOWN_BLOCK_RULES.paragraph.exec(
      `${taskText}\n${nextLines[0].trimStart()}`
    )
    if (!wrap?.[0].trimEnd().includes('\n')) {
      return raw
    }
    // Tiptap dedents these lines together, and the first one fully, before it opens blocks in them.
    const sharedIndent = nextLines.reduce(
      (indent, line) => (line.trim() ? Math.min(indent, line.search(/\S/)) : indent),
      Infinity
    )
    const lines = [
      taskText,
      nextLines[0].trimStart(),
      ...nextLines.slice(1).map((line) => line.slice(sharedIndent))
    ]
    const paragraph = this.readFirstBlock(`${lines.join('\n')}\n`)
    if (paragraph?.type !== 'paragraph') {
      return raw
    }
    // An extension start can clip the paragraph inside a line, which must then stay with the block it opens.
    let unread = countVisible(paragraph.raw) - countVisible(lines[0])
    let breaks = 0
    while (unread > 0) {
      unread -= countVisible(lines[breaks + 1])
      breaks += unread >= 0 ? 1 : 0
    }
    // Untrimmed, as trimming also drops a U+2028 at the start of a line.
    const joined = [taskLine, ...nextLines].slice(0, breaks + 1).join('')
    const rest = lines.slice(breaks + 1)
    const [firstIndent, ...laterIndents] = rest
      .filter((line) => line.trim())
      .map((line) => line.search(/\S/))
    // Tiptap reads the task's line up to a U+2028 or U+2029, and strips the first line left below it on its own.
    if (
      /[\u2028\u2029]/.test(joined) ||
      laterIndents.some((indent) => indent < firstIndent) ||
      INDENTED_CODE_AFTER_BLANK.test(rest.join('\n'))
    ) {
      return raw
    }
    return raw.replace(/\n/g, (lineBreak) => (breaks-- > 0 ? WRAPPED_TASK_LINE : lineBreak))
  }

  /** The search reads only the first top-level block, so lexing nested ones would add a pass per level. */
  isNestedInTaskTextSearch(source: string): boolean {
    return this.taskTextSearch !== undefined && this.taskTextSearch !== source
  }

  // Lexes with the registered extensions, such as math, and drops what that queues or defines.
  private readFirstBlock(source: string): Token | undefined {
    const { inlineQueue, tokens } = this.lexer
    const { links } = tokens
    this.taskTextSearch = source
    this.lexer.inlineQueue = []
    tokens.links = {}
    try {
      return this.lexer.blockTokens(source, [])[0]
    } finally {
      this.taskTextSearch = undefined
      this.lexer.inlineQueue = inlineQueue
      tokens.links = links
    }
  }

  // Marked v18 lazy quotes call list directly then read raw, bypassing Tiptap’s no-break-space list tokenizer.
  list(source: string): Tokens.List | undefined {
    const token = super.list(source)
    for (const item of token?.items ?? []) {
      item.raw = this.joinWrappedTaskText(item.raw).replace(BARE_CHECKBOX_BULLET, '')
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
      return token && this.withSourceTarget(token, source)
    }
    const escapedLabel = label.replace(INLINE_HTML_ENVELOPE, '\\[$1\\]')
    const escaped = super.link(escapedLabel + source.slice(label.length))
    // Rich mode rejects a file whose `<…>` target is respelled, so the link stays text and saves as written.
    if (!escaped || TRANSPORT_ENVELOPE.test(`${escaped.href} ${escaped.title ?? ''}`)) {
      return undefined
    }
    const added = escapedLabel.length - label.length
    return { ...escaped, raw: source.slice(0, escaped.raw.length - added) }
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
    const token = super.def(source)
    if (!token?.raw.includes(this.envelopePrefix)) {
      return token
    }
    const decoded = this.decodeEnvelopes(token.raw)
    const definition = decoded && super.def(decoded)
    return definition && definition.raw === decoded ? { ...definition, raw: token.raw } : undefined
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
    const end = token ? findProseUrlEnd(token.raw) : -1
    return end === -1 ? token : super.url(source.slice(0, end))
  }
}

export function createTiptapMarkedFacade(transportKey: string): typeof marked {
  const registry = new Marked()

  // Tiptap 3.22.5 parses via new instance.Lexer, so that constructor must retain the injected private registry.
  class RegistryLexer extends Lexer {
    private readonly registeredExtensions = this.options.extensions
    inlineTokens(source: string, tokens?: Token[]): Token[] {
      const previous = this.options.extensions
      // Nested links and marks parse a new string, even when the parent has active cursors.
      const starts = this.registeredExtensions?.startInline
      const startInline =
        source.length > 4096 ? starts?.map(createMarkdownTokenizerStartCursor) : starts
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
      if (!(tokenizer instanceof RichMarkdownTokenizer)) {
        return run()
      }
      return tokenizer.isNestedInTaskTextSearch(source)
        ? (tokens ?? [])
        : tokenizer.withFreshParagraphEnd(run)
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
        tokenizer:
          options?.tokenizer ??
          registry.defaults.tokenizer ??
          new RichMarkdownTokenizer(transportKey),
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
