import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { createProseDirectionPlugin } from '@/lib/tiptap/prose-direction-plugin'

const PROSE_BLOCKS = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'tableCell',
  'tableHeader'
])

function proseText(node: Node): string {
  if (node.isText) {
    return node.marks.some((mark) => mark.type.name === 'code') ? '' : (node.text ?? '')
  }
  if (!PROSE_BLOCKS.has(node.type.name)) {
    return ''
  }
  const parts: string[] = []
  node.forEach((child) => parts.push(proseText(child)))
  return parts.join('')
}

export const RichMarkdownProseDirection = Extension.create({
  name: 'richMarkdownProseDirection',
  addProseMirrorPlugins() {
    return [
      createProseDirectionPlugin({
        blockTypes: PROSE_BLOCKS,
        attribute: 'data-prose-direction',
        readText: proseText
      })
    ]
  }
})
