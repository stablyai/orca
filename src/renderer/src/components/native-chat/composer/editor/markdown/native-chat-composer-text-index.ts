import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { COLLAPSED_PASTE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { promptLeafText } from '../native-chat-prompt-document'

function indexLeafText(node: ProseMirrorNode): string {
  // Collapsed paste cards render as opaque tiles; keep them single-line so surrounding Markdown stays styled.
  return node.type.name === COLLAPSED_PASTE_NODE ? '\uFFFC' : (node.text ?? promptLeafText(node))
}

/** Prompt-text offsets and document positions for a document of one paragraph per line, both ways
 *  in O(log lines + pills on the line). */
export type PromptTextIndex = {
  text: string
  position: (offset: number) => number
  offset: (position: number) => number
  /** The line holding a text offset. */
  line: (offset: number) => number
  /** Where a line's paragraph node starts and ends. */
  paragraph: (line: number) => { from: number; to: number }
}

function lastAtOrBefore(sorted: readonly number[], value: number): number {
  let low = 0
  let high = sorted.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (sorted[middle] <= value) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return low
}

/** Null unless every top-level node is a paragraph, as the composer's schema keeps it. */
export function promptTextIndex(doc: ProseMirrorNode): PromptTextIndex | null {
  const lineStarts: number[] = []
  const paragraphStarts: number[] = []
  let text = ''
  let position = 0
  for (let index = 0; index < doc.childCount; index++) {
    const paragraph = doc.child(index)
    if (paragraph.type.name !== 'paragraph') {
      return null
    }
    lineStarts.push(index === 0 ? 0 : text.length + 1)
    paragraphStarts.push(position)
    let line = ''
    paragraph.forEach((node) => {
      line += indexLeafText(node)
    })
    // A pill whose text holds a newline would break the line count; leave such drafts plain.
    if (line.includes('\n')) {
      return null
    }
    text += index === 0 ? line : `\n${line}`
    position += paragraph.nodeSize
  }
  const line = (offset: number): number => lastAtOrBefore(lineStarts, offset)
  return {
    text,
    line,
    paragraph: (index) => ({
      from: paragraphStarts[index],
      to: paragraphStarts[index] + doc.child(index).nodeSize
    }),
    position: (offset) => {
      const index = line(offset)
      let column = offset - lineStarts[index]
      let at = paragraphStarts[index] + 1
      const paragraph = doc.child(index)
      for (let child = 0; child < paragraph.childCount && column > 0; child++) {
        const node = paragraph.child(child)
        const length = indexLeafText(node).length
        if (node.isText && column <= length) {
          return at + column
        }
        // Inside a pill's text resolves past the pill.
        at += node.nodeSize
        column -= Math.min(column, length)
      }
      return at
    },
    offset: (target) => {
      const index = lastAtOrBefore(paragraphStarts, target)
      let offset = lineStarts[index]
      let at = paragraphStarts[index] + 1
      doc.child(index).forEach((node) => {
        if (at >= target) {
          return
        }
        const length = indexLeafText(node).length
        offset += node.isText ? Math.min(length, target - at) : length
        at += node.nodeSize
      })
      return offset
    }
  }
}
