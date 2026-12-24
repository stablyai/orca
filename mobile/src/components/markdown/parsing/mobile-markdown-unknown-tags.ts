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
const TOKEN_START = '&\uE000ORCA_MD_TAG_'
const TOKEN = /&\uE000ORCA_MD_TAG_(\d+)\uE000;/g
const TOKEN_HERE = /&\uE000ORCA_MD_TAG_(\d+)\uE000;/y
const TOKEN_IN_URL = /&%EE%80%80ORCA_MD_TAG_(\d+)%EE%80%80;/g
/** `<https://example.com>` and `<me@example.com>` are links. */
const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]+:[^\s<>]*|[\w.+-]+@[\w.-]+)>$/i
/** A tag's indentation in HTML, which Markdown could read as code; fenced code keeps its own. */
const FENCE_OR_TAG_INDENT =
  /(`{3,}|~{3,})[\s\S]*?(?:\1|(?![\s\S]))|^[ \t]+(?=&\uE000ORCA_MD_TAG_)/gm

/** `[a](<my file.md>)`'s destination, or a tag inside another's: `<a href=<Foo>>`. */
function isPartOfMarkup(html: string, offset: number): boolean {
  return (
    html.startsWith('](', offset - 2) ||
    (html[offset - 1] === '=' &&
      html.lastIndexOf('<', offset - 1) > html.lastIndexOf('>', offset - 1))
  )
}

function hideTypedTags(html: string, tags: string[]): string {
  const drawn = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
    ? NO_TAGS
    : mobileMarkdownAllowedTagNames
  return replaceUnknownTags(html, drawn, (tag, offset) =>
    AUTOLINK.test(tag) || isPartOfMarkup(html, offset)
      ? tag
      : `${TOKEN_START}${tags.push(tag) - 1}\uE000;`
  ).replace(FENCE_OR_TAG_INDENT, (match, fence?: string) => (fence ? match : ''))
}

/** The text with its tokens as the tags they stand for. */
export function showTags(text: string, { typedTags }: MathEnv): string {
  return typedTags?.length
    ? text.replace(TOKEN, (token, index: string) => typedTags[Number(index)] ?? token)
    : text
}

/** Puts tags back where the parser kept text whole: code, image alt text and link destinations. */
function showTagsInToken(token: Token, env: MathEnv): void {
  token.content = showTags(token.content, env)
  token.info = showTags(token.info, env)
  for (const attr of token.attrs ?? []) {
    attr[1] = attr[1].replace(TOKEN_IN_URL, (match, index: string) =>
      encodeURI(env.typedTags?.[Number(index)] ?? match)
    )
  }
}

export function mobileMarkdownUnknownTags(markdown: MarkdownIt): void {
  markdown.core.ruler.before('block', 'typed_tags_start', ({ env, src }) => {
    // Text that already spells a token could pull tags in, so its HTML blocks drop theirs.
    if (env.chatMath === true && env.typedTags === undefined) {
      env.typedTags = src.includes(TOKEN_START) ? null : []
    }
  })
  markdown.inline.ruler.before('entity', 'typed_tag', (state, silent) => {
    if (!state.env.typedTags?.length || !state.src.startsWith(TOKEN_START, state.pos)) {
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
    if (!env.typedTags) {
      return
    }
    for (const token of tokens) {
      const nested = env.typedTags.length > 0
      if (token.type === 'html_block') {
        token.content = hideTypedTags(token.content, env.typedTags)
      } else if (nested && token.type !== 'inline') {
        showTagsInToken(token, env)
      }
      for (const child of token.children ?? []) {
        if (nested && child.type !== 'typed_tag') {
          showTagsInToken(child, env)
        }
        if (
          child.type === 'typed_tag' ||
          (child.type === 'html_inline' &&
            htmlRendersAsText(child.content, mobileMarkdownAllowedTagNames))
        ) {
          child.type = 'text'
        }
      }
    }
  })
}
