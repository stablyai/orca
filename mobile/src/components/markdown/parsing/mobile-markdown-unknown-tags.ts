import type MarkdownIt from 'markdown-it'
import {
  htmlRendersAsText,
  replaceUnknownTags
} from '../../../../../src/shared/markdown/comment-markdown-unknown-html-as-text'
import { mobileMarkdownAllowedTagNames } from './mobile-markdown-allowed-tag-names'

// Chat shows a tag it does not draw (`<Modal />`) as typed, by desktop's rule. GitHub text and files
// keep dropping it, as github.com does.

const NO_TAGS: ReadonlySet<string> = new Set()

/** ASCII as private-use characters, which are neither HTML nor Markdown: while an HTML block becomes
 *  Markdown, nothing inside a typed tag can turn into a link, an image or markup. */
const TYPED_BASE = 0x10f000
const TYPED = /[\u{10f000}-\u{10f07f}]/gu
const TYPED_LINE_INDENT = /^[ \t]+(?=[\u{10f000}-\u{10f07f}])/gmu

function hideTag(tag: string): string {
  return Array.from(tag, (char) =>
    char < '\x80' ? String.fromCodePoint(TYPED_BASE + char.charCodeAt(0)) : char
  ).join('')
}

/** Text from an HTML block with its typed tags back. */
export function showTypedTags(text: string): string {
  return text.replace(TYPED, (char) => String.fromCharCode(char.codePointAt(0)! - TYPED_BASE))
}

function hideTypedTags(html: string): string {
  const drawn = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
    ? NO_TAGS
    : mobileMarkdownAllowedTagNames
  const hidden = replaceUnknownTags(html, drawn, (tag, offset) =>
    // `[a](<my file.md>)` is a link's destination.
    html.startsWith('](', offset - 2) ? tag : hideTag(tag)
  )
  // Indentation under a parent tag is no Markdown code.
  return hidden.replace(TYPED_LINE_INDENT, '')
}

export function mobileMarkdownUnknownTags(markdown: MarkdownIt): void {
  markdown.core.ruler.before('text_join', 'unknown_tags', ({ env, tokens }) => {
    if (env.chatMath !== true) {
      return
    }
    const show = env.hasTypedTags === true ? showTypedTags : (text: string) => text
    for (const token of tokens) {
      if (token.type === 'html_block') {
        const html = hideTypedTags(token.content)
        env.hasTypedTags ||= html !== token.content
        token.content = html
        continue
      }
      token.content = show(token.content)
      for (const child of token.children ?? []) {
        if (child.type !== 'html_inline') {
          child.content = show(child.content)
        } else if (htmlRendersAsText(child.content, mobileMarkdownAllowedTagNames)) {
          child.type = 'text'
        }
      }
    }
  })
}
