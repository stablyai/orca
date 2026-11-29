import type { Nodes } from 'mdast'
import { parseMobileMarkdownTree } from '../../../../components/markdown/parsing/mobile-markdown-tree'
import { plainText } from '../../../../components/markdown/parsing/mobile-markdown-plain-text'
import { withoutSeverityLine } from './pr-comment-severity'

// Blocks a one-glance preview skips: the thread page shows them in full.
const SKIPPED = new Set(['code', 'details', 'table', 'thematicBreak', 'math', 'html', 'definition'])

function blockText(node: Nodes): string {
  if (SKIPPED.has(node.type)) {
    return ''
  }
  if (node.type === 'paragraph' || node.type === 'heading') {
    return plainText(node)
  }
  if (!('children' in node)) {
    return ''
  }
  const parts: string[] = []
  for (const child of node.children) {
    const text = blockText(child)
    if (text) {
      parts.push(text)
    }
  }
  return parts.join(' ')
}

/** A comment's words as one run of prose for a clamped row: no markup, code, folded sections or severity head. */
export function prCommentPreview(body: string): string {
  const root = parseMobileMarkdownTree(withoutSeverityLine(body), false)
  return blockText(root).replace(/\s+/g, ' ').trim()
}
