import type { Element, Root } from 'hast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import emojiNameData from './github-emoji-names.json'

const SHORTCODE = /:([a-z0-9_+-]+)(?=:)/g
// GitHub draws a text's emoji only if its first `:word:`, known or not, starts it or follows a space.
const FIRST_SHORTCODE = /:[A-Za-z0-9_+-]+:/
const SPACE_OR_NEWLINE = /[ \n]/

let emojiNames: ReadonlyMap<string, string> | undefined

function readEmojiNames(): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const [emoji, list] of Object.entries(emojiNameData)) {
    for (const name of list.split(' ')) {
      names.set(name, emoji)
    }
  }
  return names
}

export function gitHubEmoji(name: string): string | undefined {
  emojiNames ??= readEmojiNames()
  return emojiNames.get(name)
}

function replaceShortcodes(value: string): string {
  const first = FIRST_SHORTCODE.exec(value)
  if (!first || (first.index > 0 && !SPACE_OR_NEWLINE.test(value[first.index - 1]))) {
    return value
  }
  let out = ''
  let cursor = 0
  for (const match of value.matchAll(SHORTCODE)) {
    const emoji = gitHubEmoji(match[1])
    // The closing colon of a drawn emoji can't open the next one.
    if (emoji && match.index >= cursor) {
      out += value.slice(cursor, match.index) + emoji
      cursor = match.index + match[0].length + 1
    }
  }
  return out + value.slice(cursor)
}

function drawEmoji(node: Root | Element): void {
  for (const child of node.children) {
    if (child.type === 'text') {
      child.value = replaceShortcodes(child.value)
    } else if (child.type === 'element' && child.tagName !== 'code' && child.tagName !== 'pre') {
      drawEmoji(child)
    }
  }
}

/** Draws GitHub's `:name:` emoji; code, unknown names and image-only names (`:octocat:`) stay as typed. */
function rehypeGitHubEmojiShortcodes(): (tree: Root) => void {
  return (tree) => drawEmoji(tree)
}

/** Markdown for GitHub issue, pull request and comment text. */
export const gitHubEmojiMarkdown: CommentMarkdownExtension = {
  remarkPlugins: [],
  rehypePlugins: [rehypeGitHubEmojiShortcodes],
  sanitizeAttributes: {},
  components: {}
}
