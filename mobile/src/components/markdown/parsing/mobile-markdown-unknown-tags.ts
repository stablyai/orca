import type MarkdownIt from 'markdown-it'
import type { Nodes, Root } from 'mdast'
import {
  htmlRendersAsText,
  replaceUnknownTags
} from '../../../../../src/shared/markdown/comment-markdown-unknown-html-as-text'
import type { MathEnv } from '../math/mobile-markdown-math'
import { mobileMarkdownAllowedTagNames } from './mobile-markdown-allowed-tag-names'

// Chat shows a tag it does not draw (`<Modal />`) as typed, by desktop's rule. GitHub text and files
// keep dropping it, as github.com does.

const NO_TAGS: ReadonlySet<string> = new Set()
const TAG_TOKEN_PREFIX = '\uE000ORCA_MD_TAG_'
const TAG_TOKEN = /\uE000ORCA_MD_TAG_(\d+)\uE000/g
/** `<https://example.com>` and `<me@example.com>` are links. */
const AUTOLINK = /^<(?:[a-z][a-z0-9+.-]+:[^\s<>]*|[^\s<>:/]+@[^\s<>]+)>$/i
/** A tag's indentation in HTML, which Markdown could read as code; fenced code keeps its own. */
const FENCE_OR_TAG_INDENT = /```[\s\S]*?(?:```|(?![\s\S]))|^[ \t]+(?=\uE000ORCA_MD_TAG_)/gm

/** An HTML block with its typed tags as tokens in `tags`, so nothing inside one becomes a link, an
 *  image or markup while the block is turned into Markdown. */
function hideTypedTags(html: string, tags: string[]): string {
  const drawn = htmlRendersAsText(html, mobileMarkdownAllowedTagNames)
    ? NO_TAGS
    : mobileMarkdownAllowedTagNames
  const hidden = replaceUnknownTags(html, drawn, (tag, offset) =>
    // `[a](<my file.md>)` is a link's destination.
    AUTOLINK.test(tag) || html.startsWith('](', offset - 2)
      ? tag
      : `${TAG_TOKEN_PREFIX}${tags.push(tag) - 1}\uE000`
  )
  return hidden.replace(FENCE_OR_TAG_INDENT, (match) => (match.startsWith('`') ? match : ''))
}

export function mobileMarkdownUnknownTags(markdown: MarkdownIt): void {
  markdown.core.ruler.before('text_join', 'unknown_tags', ({ env, tokens }) => {
    if (env.chatMath !== true) {
      return
    }
    for (const token of tokens) {
      if (token.type === 'html_block') {
        token.content = hideTypedTags(token.content, (env.typedTags ??= []))
      }
      for (const child of token.children ?? []) {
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

/** The drawn tree with the typed tags its HTML blocks held put back as text. */
export function restoreTypedTags(root: Root, { typedTags }: MathEnv): Root {
  if (!typedTags?.length) {
    return root
  }
  const restore = (text: string): string =>
    text.replace(TAG_TOKEN, (token, index: string) => typedTags[Number(index)] ?? token)
  const visit = (node: Nodes): void => {
    if ('value' in node) {
      node.value = restore(node.value)
      if ('source' in node) {
        node.source = restore(node.source)
      }
    } else if (node.type === 'image') {
      node.alt = node.alt && restore(node.alt)
    }
    if (node.type === 'details') {
      node.summary.forEach(visit)
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(root)
  return root
}
