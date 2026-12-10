import type { Root } from 'mdast'
import { visitParents } from 'unist-util-visit-parents'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { emojiForShortcode } from '@/lib/workspace/display/workspace-emoji-shortcodes'

const SHORTCODE = /:([a-z0-9_+-]+):/g

// GitLab uses gemoji names; the vendored emojibase set covers the common ones (`:white_check_mark:`, `:tada:`).
export function replaceGitLabEmojiShortcodes(text: string): string {
  return text.includes(':')
    ? text.replace(SHORTCODE, (whole, name: string) => emojiForShortcode(name) ?? whole)
    : text
}

// Only `text` nodes: inline code and code blocks keep shortcodes as typed.
export function remarkGitLabEmojiShortcodes(): (tree: Root) => void {
  return (tree) => {
    visitParents(tree, 'text', (node) => {
      node.value = replaceGitLabEmojiShortcodes(node.value)
    })
  }
}

export const gitLabMarkdownExtension: CommentMarkdownExtension = {
  remarkPlugins: [remarkGitLabEmojiShortcodes],
  // Rewrites inline text only, so block splitting keeps GFM's grammar.
  extraFlowSyntaxMarkers: [],
  sanitizeAttributes: {},
  components: {}
}
