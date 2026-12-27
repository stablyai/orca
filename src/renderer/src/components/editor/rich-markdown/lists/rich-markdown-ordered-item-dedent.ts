import { isListBlockContentLine, listThematicBreak } from './rich-markdown-ordered-list-lines'

type Fence = { marker: string; indent: number; outputIndent: number }

export const LIST_ITEM_MARKERS = /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)+/
const TASK_LINE = /^[ \t]*[-+*]\s+\[[ xX]\][^\S\r\n]/
export const FENCE_OPENER = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/

/** Cut leading spaces and tabs (stops of 4) up to `columns`; other Unicode spaces are text. */
export function cutColumns(line: string, columns = Infinity): { width: number; rest: string } {
  const length = /^[ \t]*/.exec(line)?.[0].length ?? 0
  if (!line.slice(0, length).includes('\t')) {
    return { width: length, rest: line.slice(Math.min(length, columns)) }
  }
  let width = 0
  let index = 0
  while (width < columns && index < length) {
    width += line[index] === '\t' ? 4 - (width % 4) : 1
    index += 1
  }
  return { width, rest: ' '.repeat(Math.max(width - columns, 0)) + line.slice(index) }
}

export function closesFence(line: string, marker: string): boolean {
  const text = line.trim()
  return text.length >= marker.length && text === marker[0].repeat(text.length)
}

/**
 * Cut an item's block lines by the first one's indent, so nested code keeps its shape. A shallower
 * list item lowers the cut for the lines it owns. A closed fence moves with its opener until a
 * shallower list item; a delimiter 4 or more columns past the content of the list item above it
 * opens no fence. A fence may open on a list item's own line, after one or more markers.
 * When the block starts with a task, a task one column deeper is a sibling. At or within the first
 * task's column, only lazy text or a table directly below a task stays in it; a block start, or
 * anything after a blank line, is a sibling.
 */
export function dedentOrderedItemBlock(blockLines: string[]): string {
  const firstIndex = blockLines.findIndex((line) => line.trim() !== '')
  if (firstIndex === -1) {
    return ''
  }
  const lines = blockLines.slice(firstIndex)
  const startsWithTask = TASK_LINE.test(lines[0])
  const lastBacktickCloser = lines.findLastIndex((line) => closesFence(line, '```'))
  const lastTildeCloser = lines.findLastIndex((line) => closesFence(line, '~~~'))
  let baseIndent = cutColumns(lines[0]).width
  let sawBlank = false
  let leftTask = false
  let contentIndent = 0
  let fence: Fence | null = null

  const dedentLine = (line: string, index: number): string => {
    if (line.trim() === '') {
      sawBlank ||= !fence
      return ''
    }
    const indent = cutColumns(line).width
    const isListItem = LIST_ITEM_MARKERS.test(line)
    if (fence && isListItem && indent < fence.indent) {
      fence = null
    }
    if (fence) {
      const code = ' '.repeat(fence.outputIndent) + cutColumns(line, fence.indent).rest
      if (indent - fence.indent < 4 && closesFence(line, fence.marker)) {
        fence = null
      }
      return code
    }
    if (isListItem) {
      baseIndent = Math.min(baseIndent, indent)
    }
    const depth = indent - baseIndent
    const text = cutColumns(line, indent).rest
    let out = ' '.repeat(Math.max(depth, 0)) + text
    if (startsWithTask && TASK_LINE.test(line)) {
      sawBlank = false
      leftTask = false
      if (depth === 1) {
        out = text
      }
    } else if (startsWithTask && depth > 0) {
      if (depth === 1) {
        out = ` ${out}`
      }
    } else if (startsWithTask) {
      if (sawBlank || isListBlockContentLine(line) || listThematicBreak.test(text)) {
        leftTask = true
      }
      if (!leftTask) {
        out = `  ${out}`
      }
    }
    if (isListItem) {
      contentIndent = LIST_ITEM_MARKERS.exec(out)?.[0].length ?? 0
    }
    const itemText = isListItem ? ' '.repeat(contentIndent) + out.slice(contentIndent) : out
    const marker = FENCE_OPENER.exec(itemText)?.[1]
    const outputIndent = cutColumns(itemText).width
    if (
      marker &&
      outputIndent - contentIndent < 4 &&
      index < (marker.startsWith('`') ? lastBacktickCloser : lastTildeCloser)
    ) {
      fence = { marker, indent: indent + outputIndent - cutColumns(out).width, outputIndent }
    }
    return out
  }
  return lines.map(dedentLine).join('\n').trimEnd()
}
