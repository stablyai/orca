import type MarkdownIt from 'markdown-it'
import {
  htmlRendersAsText,
  replaceUnknownTags
} from '../../../../../src/shared/markdown/comment-markdown-unknown-html-as-text'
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
const TOKEN_SOURCE = `${START}(\\d+)\uE000>`
const TOKEN = new RegExp(TOKEN_SOURCE, 'g')
const TOKEN_HERE = new RegExp(TOKEN_SOURCE, 'y')
/** Without its brackets, a token was the whole `<address>` of a link: `[a](<my file.md>)`. */
const TOKEN_IN_URL = new RegExp(`(%3C)?%EE%80%80${NAME}(\\d+)%EE%80%80(?:%3E)?`, 'g')
const CODE_OR_MATH = '^[^\\n`~$]*(`{3,}|~{3,}|\\$\\$)[\\s\\S]*?(?:\\1|(?![\\s\\S]))'
const TAG_LINE = `(?:${START}\\d+\uE000>[ \\t]*)+$`
/** A tag's indentation in HTML, which Markdown could read as code. */
const TAG_INDENT = new RegExp(`${CODE_OR_MATH}|^[ \\t]+(?=${START})`, 'gm')
/** The break between a line of tags and one of Markdown, like a list or table in `<example>`, with
 *  indentation there that would make it code. */
const TAG_LINE_EDGE = new RegExp(
  `${CODE_OR_MATH}|(^${TAG_LINE}\\n)(?!${TAG_LINE}|\\s*$)(?:\\t| {4})?[ \\t]*|(^(?!${TAG_LINE}).+\\n)(?=${TAG_LINE})`,
  'gm'
)
/** `<https://example.com>` and `<me@example.com>` are links. */
const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]+:[^\s<>]*|[\w.+-]+@[\w.-]+)>$/i
/** A tag with a stray quote (`<Foo it's>`), which the shared rule does not match. */
const LOOSE_TAG = /<\/?([a-z][a-z0-9-]*)(?=[\s/>])[^<>]*>/gi
/** HTML whose text is code, never Markdown. */
const CODE_BLOCK = /^\s*<(?:\?|!\[CDATA\[|(?:script|style|textarea)[\s>])/i

/** An HTML block with its typed tags as tokens for `tags`. */
function hideTypedTags(html: string, tags: string[]): string {
  const hide = (typed: string): string =>
    AUTOLINK.test(typed) ? typed : `${START}${tags.push(typed) - 1}\uE000>`
  if (CODE_BLOCK.test(html)) {
    return hide(html.trimEnd())
  }
  const onlyTyped = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
  const drawn = onlyTyped ? NO_TAGS : mobileMarkdownAllowedTagNames
  const hidden = replaceUnknownTags(html, drawn, hide)
    .replace(LOOSE_TAG, (tag, name: string) => (drawn.has(name.toLowerCase()) ? tag : hide(tag)))
    .replace(TAG_INDENT, (match, code?: string) => (code ? match : ''))
  return onlyTyped
    ? hidden.replace(TAG_LINE_EDGE, (match, code?: string, tagLine?: string, line?: string) =>
        code ? match : `${tagLine ?? line}\n`
      )
    : hidden
}

/** The text with its tokens as the tags they stand for. */
export function showTags(text: string, { typedTags }: MathEnv): string {
  return typedTags?.length
    ? text.replace(TOKEN, (token, index: string) => typedTags[Number(index)] ?? token)
    : text
}

/** Puts tags back where the parser kept text whole: code, image alt text and addresses. */
function showTagsInToken(token: Token, env: MathEnv, encode: (url: string) => string): void {
  token.content = showTags(token.content, env)
  token.info = showTags(token.info, env)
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
        token.content = hideTypedTags(token.content, (env.typedTags ??= []))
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
