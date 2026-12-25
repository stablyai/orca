import type MarkdownIt from 'markdown-it'
import { htmlRendersAsText } from '../../../../../src/shared/markdown/comment-markdown-unknown-html-as-text'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import type { MathEnv } from '../math/mobile-markdown-math'
import { mobileMarkdownAllowedTagNames } from './mobile-markdown-allowed-tag-names'

// Chat shows a tag it does not draw (`<Modal />`) as typed, by desktop's rule. GitHub text and files
// keep dropping it, as github.com does.
//
// An HTML block is cleaned into Markdown and parsed again, so its typed tags wait in `env.typedTags`
// behind tokens: nothing inside one can become a link, an image or markup.

const NO_TAGS: ReadonlySet<string> = new Set()
/** Random, so no message can spell a token and pull a tag in. */
const NAME = `ORCA_MD_TAG_${Math.floor(Math.random() * 1e12)}_`
// `<` ends an address and text for the parser as the tag's own did, and no HTML rule takes `<\uE000`.
const START = `<\uE000${NAME}`
/** `o` marks a tag that opens and never closes, which can sit in a sentence or list; `c` any other. */
const TOKEN_SOURCE = `${START}[co](\\d+)\uE000>`
const TOKEN = new RegExp(TOKEN_SOURCE, 'g')
const TOKEN_HERE = new RegExp(TOKEN_SOURCE, 'y')
/** Without its brackets, a token was the whole `<address>` of a link: `[a](<my file.md>)`. */
const TOKEN_IN_URL = new RegExp(`(%3C)?%EE%80%80${NAME}[co](\\d+)%EE%80%80(?:%3E)?`, 'g')

const CODE_OR_MATH = '^[^\\n`~$]*(`{3,}|~{3,}|\\$\\$)[\\s\\S]*?(?:\\1|(?![\\s\\S]))'
const REST_OF_TAG_LINE = `\\d+\uE000>[ \\t]*(?:${START}[co]\\d+\uE000>[ \\t]*)*`
/** The start of a list item, table row, quote, heading, rule or fence. */
const BLOCK_MARKER = ' {0,3}(?:(?:[-+*]|\\d{1,9}[.)])[ \\t]|[|>#]|-{3}|`{3}|~{3})'
/** Indentation of a tag's line that Markdown could read as code; three spaces keep it in a list item. */
const TAG_INDENT = new RegExp(`${CODE_OR_MATH}|^(?: {4}|\\t| +\\t)[ \\t]*(?=${START})`, 'gm')
/** The tags a block starts with: like the space there, the indentation after them means nothing. */
const LEADING_TAGS = new RegExp(`^(?:${TOKEN_SOURCE}\\s*)*`)
/** A line of tags whose paragraph must end there, and the next line's indentation. */
const AFTER_TAG_LINE = new RegExp(
  [
    CODE_OR_MATH,
    `(^ {0,3}${START}c${REST_OF_TAG_LINE}\\n)(?! {0,3}${START}|\\s*(?![\\s\\S]))(?:[ \\t]*\\n)*([ \\t]*)`,
    `(^ {0,3}${START}o${REST_OF_TAG_LINE}\\n)(?=\\s*${BLOCK_MARKER})(?:[ \\t]*\\n)*([ \\t]*)`
  ].join('|'),
  'gm'
)
/** A line of words right before a line of tags that ends its paragraph. */
const BEFORE_TAG_LINE = new RegExp(
  `${CODE_OR_MATH}|^(?! {0,3}${START})[^\\S\\n]*\\S.*\\n(?= {0,3}${START}c${REST_OF_TAG_LINE}$)`,
  'gm'
)

/** `{…}` with braces up to three deep, as in `style={{ width: 10 }}`. */
const BRACES = [0, 1].reduce(
  (inner) => `\\{[^{}]*(?:${inner}[^{}]*)*\\}`,
  '\\{[^{}]*(?:\\{[^{}]*\\}[^{}]*)*\\}'
)
/** Only one form fits any value, or a tag that never ends would be tried in every combination. */
const VALUE = `${BRACES}|"[^"]*"|'[^']*'|(?!\\{)[^"'=<>\`\\s]+`
const ATTRIBUTE = `\\s+(?:[a-z_:@][\\w:.-]*(?:\\s*=\\s*(?:${VALUE}))?|${BRACES})`
const NAME_PATTERN = '[a-z][\\w:.-]*'
/** A comment; an HTML or JSX tag, captured; or anything else shaped like a tag, quotes respected where
 *  they pair. */
const TAG_SHAPED = new RegExp(
  [
    '<!--[\\s\\S]*?(?:-->|(?![\\s\\S]))',
    `(<(?:${NAME_PATTERN}(?:${ATTRIBUTE})*\\s*/?|/${NAME_PATTERN}\\s*)>)`,
    '</?[a-z](?:(?:[^"\'<>]|"[^"]*"|\'[^\']*\')*>|[^<>]*>)'
  ].join('|'),
  'gi'
)
/** `<https://example.com>` and `<me@example.com>` are links. */
const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]+:[^\s<>]*|[\w.+-]+@[\w.-]+)>$/i
/** HTML whose text is code, never Markdown. */
const CODE_BLOCK = /^\s*<(?:\?|!\[CDATA\[|(?:script|style|textarea)[\s>])/i

/** Whether tag-shaped text is a tag and not an inequality (`i<len) … =>`) that runs over code, math or
 *  Markdown to a later `>`. */
function isTag(shaped: string, valid: boolean, before: string): boolean {
  const afterWord = /[\w<]/.test(before)
  if (valid) {
    // `Map<string>` is one; `n<max then stop\n>` only reads like one.
    return !afterWord || /=|\/>$/.test(shaped) || !/\s/.test(shaped)
  }
  return (
    !afterWord &&
    /["'={]/.test(shaped) &&
    !/[`$]/.test(shaped) &&
    !(shaped.includes('\n') && shaped.includes(']('))
  )
}

/** The text with its tokens as the tags they stand for. */
export function showTags(text: string, { typedTags }: MathEnv): string {
  return typedTags?.length
    ? text.replace(TOKEN, (token, index: string) => typedTags[Number(index)] ?? token)
    : text
}

/** An HTML block with its typed tags as tokens for `env.typedTags`. */
function hideTypedTags(block: string, env: MathEnv): string {
  const tags = (env.typedTags ??= [])
  // What an outer block's clean-up left can be a block itself, with tokens already in it.
  const html = showTags(block, env)
  const closed = new Set(html.match(/<\/[a-z][^\s<>]*/gi)?.map((tag) => tag.slice(2)))
  const tokens = new Map<string, string>()
  // Equal tags share a token, so `[a <Foo>]` still finds its `[a <Foo>]: address`.
  const hide = (typed: string): string => {
    const known = tokens.get(typed)
    if (known) {
      return known
    }
    const name = /^<([^\s<>/]+)/.exec(typed)?.[1]
    const kind = !name || closed.has(name) || /=|\/>$/.test(typed) ? 'c' : 'o'
    const token = `${START}${kind}${tags.push(typed) - 1}\uE000>`
    tokens.set(typed, token)
    return token
  }
  if (CODE_BLOCK.test(html)) {
    return hide(html.trimEnd())
  }
  const drawn = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
    ? NO_TAGS
    : mobileMarkdownAllowedTagNames
  // The clean-up drops an opening tag left here, so its closing tag must not stay.
  const left = new Set<string>()
  return html.replace(TAG_SHAPED, (shaped, valid: string | undefined, offset: number) => {
    const [, slash, name] = /^<(\/?)([a-z][^\s<>/"'=]*)/i.exec(shaped) ?? []
    if (!name || drawn.has(name.toLowerCase()) || AUTOLINK.test(shaped)) {
      return shaped
    }
    if (slash) {
      return left.delete(name) ? shaped : hide(shaped)
    }
    if (!isTag(shaped, valid !== undefined, html[offset - 1] ?? '')) {
      left.add(name)
      return shaped
    }
    return hide(shaped)
  })
}

/** The Markdown an HTML block became, with its lines of typed tags kept from joining or changing the
 *  list, table or rule beside them. Dropping the tag left a blank line there. */
export function splitTagLines(markdown: string): string {
  if (!markdown.includes(START)) {
    return markdown
  }
  const text = markdown.replace(TAG_INDENT, (match, code?: string) => (code ? match : '   '))
  const lead = LEADING_TAGS.exec(text)![0].length
  return text
    .replace(
      AFTER_TAG_LINE,
      (
        match,
        code: string | undefined,
        line: string | undefined,
        indent: string | undefined,
        openLine: string | undefined,
        openIndent: string | undefined,
        offset: number
      ) =>
        code
          ? match
          : `${line ?? openLine ?? ''}\n${offset < lead ? '' : (indent ?? openIndent ?? '')}`
    )
    .replace(BEFORE_TAG_LINE, (match, code?: string) => (code ? match : `${match}\n`))
}

/** Puts tags back where the parser kept text whole: code, image alt text, footnote labels and addresses. */
function showTagsInToken(token: Token, env: MathEnv, encode: (url: string) => string): void {
  token.content = showTags(token.content, env)
  token.info = showTags(token.info, env)
  if (typeof token.meta?.label === 'string') {
    token.meta.label = showTags(token.meta.label, env)
  }
  if (token.type === 'link_open' || token.type === 'image') {
    for (const attr of token.attrs ?? []) {
      attr[1] = attr[1].replace(
        TOKEN_IN_URL,
        (match, bracket: string | undefined, index: string) => {
          const tag = env.typedTags?.[Number(index)] ?? match
          return encode(bracket ? tag : tag.slice(1, -1))
        }
      )
    }
  }
}

export function mobileMarkdownUnknownTags(markdown: MarkdownIt): void {
  const { encode } = markdown.utils.lib.mdurl
  markdown.inline.ruler.before('escape', 'typed_tag', (state, silent) => {
    if (!state.env.typedTags) {
      return false
    }
    // HTML reads a backslash as text, so one before a tag escapes nothing.
    if (state.src[state.pos] === '\\' && state.src.startsWith(START, state.pos + 1)) {
      if (!silent) {
        state.pending += '\\'
      }
      state.pos += 1
      return true
    }
    TOKEN_HERE.lastIndex = state.pos
    const match = TOKEN_HERE.exec(state.src)
    const tag = match && state.env.typedTags[Number(match[1])]
    if (!tag) {
      return false
    }
    if (!silent) {
      state.push('typed_tag', '', 0).content = tag
    }
    state.pos += match[0].length
    return true
  })
  // After linkify, so an address inside a tag is no link.
  markdown.core.ruler.before('text_join', 'typed_tags', ({ env, tokens }) => {
    if (env.chatMath !== true) {
      return
    }
    for (const token of tokens) {
      if (token.type === 'html_block') {
        token.content = hideTypedTags(token.content, env)
      } else if (env.typedTags && token.type !== 'inline') {
        showTagsInToken(token, env, encode)
      }
      for (const child of token.children ?? []) {
        if (child.type === 'typed_tag') {
          child.type = 'text'
          continue
        }
        if (env.typedTags) {
          showTagsInToken(child, env, encode)
        }
        if (
          child.type === 'html_inline' &&
          htmlRendersAsText(child.content, mobileMarkdownAllowedTagNames)
        ) {
          child.type = 'text'
        }
      }
    }
  })
}
