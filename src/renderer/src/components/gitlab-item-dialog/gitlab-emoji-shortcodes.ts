import type { Nodes, Root } from 'mdast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { stripHtmlComments } from '#shared/text/html-comments'
import { remarkGitLabCalloutTitles } from './gitlab-callout-titles'
import { decodeGitLabEmojiNames } from './gitlab-emoji-names'
import { remarkGitLabImageAttributes } from './gitlab-image-attributes'
import emojiNameData from './gitlab-emoji-names.json'

// GitLab's rule: no [:alnum:] (Alphabetic, Nd) or colon either side, so `10:30:45` and `:a::b:` stay text.
// The closing colon is only looked at, so an unknown name can't eat it.
const SHORTCODE = /(?<![\p{Alphabetic}\p{Nd}:]):([a-z0-9_+-]+)(?=:(?![\p{Alphabetic}\p{Nd}:]))/gu
// GitLab leaves text inside these elements alone, raw HTML ones included.
const RAW_CODE_TAG = /<(\/?)(?:code|pre|tt)(?=[\s/>])/gi

let emojiNames: ReadonlyMap<string, string> | undefined

function replaceShortcodes(value: string, names: ReadonlyMap<string, string>): string {
  let out = ''
  let cursor = 0
  for (const match of value.matchAll(SHORTCODE)) {
    const emoji = names.get(match[1])
    if (emoji) {
      out += value.slice(cursor, match.index) + emoji
      cursor = match.index + match[0].length + 1
    }
  }
  return cursor === 0 ? value : out + value.slice(cursor)
}

function rawCodeDepthChange(html: string): number {
  let change = 0
  for (const [, closing] of stripHtmlComments(html).matchAll(RAW_CODE_TAG)) {
    change += closing ? -1 : 1
  }
  return change
}

/** Draws GitLab's `:name:` emoji in prose; code, unknown and custom emoji names stay as typed. */
function remarkGitLabEmojiShortcodes(): (tree: Root) => void {
  return (tree) => {
    const stack: Nodes[] = [tree]
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (node.type === 'text') {
        if (node.value.includes(':')) {
          emojiNames ??= decodeGitLabEmojiNames(emojiNameData)
          node.value = replaceShortcodes(node.value, emojiNames)
        }
      } else if ('children' in node) {
        let rawCodeDepth = 0
        for (const child of node.children) {
          if (child.type === 'html') {
            rawCodeDepth = Math.max(0, rawCodeDepth + rawCodeDepthChange(child.value))
          } else if (rawCodeDepth === 0) {
            stack.push(child)
          }
        }
      }
    }
  }
}

/** Markdown for GitLab issue and MR text. */
export const gitLabEmojiMarkdown: CommentMarkdownExtension = {
  remarkPlugins: [
    remarkGitLabEmojiShortcodes,
    remarkGitLabCalloutTitles,
    remarkGitLabImageAttributes
  ],
  sanitizeAttributes: { blockquote: ['dataCalloutTitle'] },
  components: {}
}
