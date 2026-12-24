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
const TOKEN_IN_URL = new RegExp(`%3C%EE%80%80${NAME}(\\d+)%EE%80%80%3E`, 'g')
const FENCED_CODE = '^[^\\n`~]*(`{3,}|~{3,})[\\s\\S]*?(?:\\1|(?![\\s\\S]))'
const TAG_LINE = `(?:${START}\\d+\uE000>[ \\t]*)+$`
/** A tag's indentation in HTML, which Markdown could read as code. */
const TAG_INDENT = new RegExp(`${FENCED_CODE}|^[ \\t]+(?=${START})`, 'gm')
/** The break between a line of tags and one of Markdown, like a list or table in `<example>`. */
const TAG_LINE_EDGE = new RegExp(
  `${FENCED_CODE}|^${TAG_LINE}\\n(?!${TAG_LINE}|\\s*$)|^(?!${TAG_LINE}).+\\n(?=${TAG_LINE})`,
  'gm'
)
/** `<https://example.com>` and `<me@example.com>` are links. */
const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]+:[^\s<>]*|[\w.+-]+@[\w.-]+)>$/i
/** Elements whose text is code, never Markdown. */
const CODE_ELEMENT = /^\s*<(?:script|style|textarea)[\s>]/i

/** `[a](<my file.md>)`'s destination, or a tag inside another's: `<a href=<Foo>>`. */
function isPartOfMarkup(html: string, offset: number): boolean {
  return (
    html.startsWith('](', offset - 2) ||
    (html[offset - 1] === '=' &&
      html.lastIndexOf('<', offset - 1) > html.lastIndexOf('>', offset - 1))
  )
}

/** Whether Markdown would read the character at `offset` as escaped. */
function isEscaped(html: string, offset: number): boolean {
  let slashes = 0
  while (html[offset - slashes - 1] === '\\') {
    slashes += 1
  }
  return slashes % 2 === 1
}

function hideTypedTags(html: string, tags: string[]): string {
  const onlyTyped = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
  const token = (typed: string): string => `${START}${tags.push(typed) - 1}\uE000>`
  if (onlyTyped && CODE_ELEMENT.test(html)) {
    return token(html.trimEnd())
  }
  const drawn = onlyTyped ? NO_TAGS : mobileMarkdownAllowedTagNames
  const hidden = replaceUnknownTags(html, drawn, (tag, offset) => {
    if (AUTOLINK.test(tag) || isPartOfMarkup(html, offset)) {
      return tag
    }
    // HTML reads a backslash as text; Markdown would escape the token with it.
    return isEscaped(html, offset) ? `\\${token(tag)}` : token(tag)
  }).replace(TAG_INDENT, (match, fence?: string) => (fence ? match : ''))
  return onlyTyped
    ? hidden.replace(TAG_LINE_EDGE, (match, fence?: string) => (fence ? match : `${match}\n`))
    : hidden
}

/** The text with its tokens as the tags they stand for. */
export function showTags(text: string, { typedTags }: MathEnv): string {
  return typedTags?.length
    ? text.replace(TOKEN, (token, index: string) => typedTags[Number(index)] ?? token)
    : text
}

/** Puts tags back where the parser kept text whole: code, image alt text and addresses. */
function showTagsInToken(token: Token, env: MathEnv): void {
  token.content = showTags(token.content, env)
  token.info = showTags(token.info, env)
  if (token.type === 'link_open' || token.type === 'image') {
    for (const attr of token.attrs ?? []) {
      attr[1] = attr[1].replace(TOKEN_IN_URL, (match, index: string) =>
        encodeURI(env.typedTags?.[Number(index)] ?? match)
      )
    }
  }
}

export function mobileMarkdownUnknownTags(markdown: MarkdownIt): void {
  markdown.inline.ruler.before('autolink', 'typed_tag', (state, silent) => {
    if (!state.env.typedTags || !state.src.startsWith(START, state.pos)) {
      return false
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
        showTagsInToken(token, env)
      }
      for (const child of token.children ?? []) {
        if (child.type === 'typed_tag') {
          child.type = 'text'
          continue
        }
        if (env.typedTags) {
          showTagsInToken(child, env)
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
