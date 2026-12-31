import type { Nodes } from 'mdast'
import { parseMobileMarkdownTree } from '../../../../components/markdown/parsing/mobile-markdown-tree'
import { withoutSeverityLine } from './pr-comment-severity'

// Blocks a one-glance preview skips: the thread page shows them in full.
const SKIPPED = new Set(['code', 'details', 'table', 'thematicBreak', 'math', 'html', 'definition'])
// A few lines need only the head of the comment; a bot's folded fix and logs can run to tens of KB.
const PREVIEW_SOURCE_CHARS = 2000

function inlineText(node: Nodes): string {
  if (node.type === 'break') {
    return ' '
  }
  if (node.type === 'html') {
    // Inline markup the parser kept as text, e.g. <kbd> or <sub>: only its words.
    return node.value.replace(/<[^>]*>/g, '')
  }
  if ('value' in node) {
    return node.value
  }
  if (node.type === 'image') {
    return node.alt ?? ''
  }
  if (!('children' in node)) {
    return ''
  }
  let text = ''
  for (const child of node.children) {
    text += inlineText(child)
  }
  return text
}

function blockText(node: Nodes): string {
  if (SKIPPED.has(node.type)) {
    return ''
  }
  if (node.type === 'paragraph' || node.type === 'heading') {
    return inlineText(node)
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
  const text = parts.join(' ')
  if (node.type === 'listItem' && node.checked != null && text.trim()) {
    return `${node.checked ? '[x]' : '[ ]'} ${text}`
  }
  return text
}

/** `wordless`: the comment has no words to show, only a suggested change or other code, images or folds. */
export type PrCommentPreview = { text: string; wordless: 'suggestion' | 'other' | null }

/** A comment's words as one run of prose for a clamped row: no markup, code or folded sections.
 *  `severityShown`: the row draws the bot's severity, so its opening severity line is left out. */
export function prCommentPreview(body: string, severityShown = false): PrCommentPreview {
  const head = body.slice(0, PREVIEW_SOURCE_CHARS)
  const root = parseMobileMarkdownTree(severityShown ? withoutSeverityLine(head) : head, false)
  const text = blockText(root).replace(/\s+/g, ' ').trim()
  if (text || root.children.length === 0) {
    return { text, wordless: null }
  }
  const suggestion = root.children.some(
    (node) => node.type === 'code' && node.lang?.toLowerCase() === 'suggestion'
  )
  return { text, wordless: suggestion ? 'suggestion' : 'other' }
}
