import { Extension } from '@tiptap/core'
import type { Mark, Node } from '@tiptap/pm/model'
import { ANY_LETTER_PATTERN } from '../../../../../../shared/text/first-strong-text-direction'
import { createProseDirectionPlugin } from '@/lib/tiptap/prose-direction-plugin'

const PROSE_BLOCKS = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'tableCell',
  'tableHeader'
])

const isLink = (mark: Mark): boolean => mark.type.name === 'link'
const isFileLink = (mark: Mark): boolean =>
  isLink(mark) && /^file:/i.test(String(mark.attrs.href ?? ''))

function proseText(node: Node, withLinks: boolean): string {
  if (node.isText) {
    const literal = node.marks.some(
      (mark) => mark.type.name === 'code' || isFileLink(mark) || (!withLinks && isLink(mark))
    )
    return literal ? '' : (node.text ?? '')
  }
  if (!PROSE_BLOCKS.has(node.type.name)) {
    return ''
  }
  const parts: string[] = []
  node.forEach((child) => parts.push(proseText(child, withLinks)))
  return parts.join('')
}

// Why: a link label inside a sentence follows the sentence; a block made only of links follows the labels.
function readText(node: Node): string {
  const text = proseText(node, false)
  return ANY_LETTER_PATTERN.test(text) ? text : proseText(node, true)
}

export const RichMarkdownProseDirection = Extension.create({
  name: 'richMarkdownProseDirection',
  addProseMirrorPlugins() {
    return [
      createProseDirectionPlugin({
        blockTypes: PROSE_BLOCKS,
        attribute: 'data-prose-direction',
        readText
      })
    ]
  }
})
