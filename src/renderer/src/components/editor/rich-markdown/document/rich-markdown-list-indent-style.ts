import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { THEMATIC_BREAK } from './rich-markdown-list-marker-style'

const MARKER = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/

type Item = {
  indent: string
  column: number
  contentColumn: number
  /** Past `contentColumn` when more than one space follows the marker. */
  textColumn: number
  /** Where the serializer writes this item. */
  canonicalColumn: number
  parent: Item | undefined
  /** Worked out once: each level asks for the two above it. */
  sourceIndent?: string
}
/** Each line that moves with an item, next to that item. */
type List = [line: number, item: Item][]

function columnAfter(space: string, start = 0): number {
  let column = start
  for (const char of space) {
    column += char === '\t' ? 4 - (column % 4) : 1
  }
  return column
}

function findLists(lines: readonly string[]): List[] {
  const lists: List[] = []
  const fences = createMarkdownFenceTracker()
  let open: Item[] = []
  let inList = false
  let afterBlankLine = true
  for (const [line, text] of lines.entries()) {
    const content = text.trimStart()
    if (!content) {
      afterBlankLine = true
      continue
    }
    const indent = text.slice(0, text.length - content.length)
    const column = columnAfter(indent)
    const inFence = fences.insideFence
    let marker = inFence || THEMATIC_BREAK.test(text) ? '' : (MARKER.exec(content)?.[0] ?? '')
    if (!inFence && (marker || afterBlankLine)) {
      open = open.filter((item) => item.contentColumn <= column)
    }
    afterBlankLine = false
    const parent = open.at(-1)
    // Four spaces outside a list make code, and a fence in it opens nothing.
    if (inFence || parent || column < 4) {
      fences.consume(content.slice(marker.length).trimStart())
    }
    if (!parent) {
      marker = column < 4 ? marker : ''
      if (marker && !inList) {
        lists.push([])
      }
      inList = marker !== ''
    }
    if (marker) {
      const canonicalColumn = parent
        ? parent.canonicalColumn + parent.contentColumn - parent.column
        : 0
      const contentColumn = column + marker.length + 1
      const padding = /^[ \t]*(?=\S)/.exec(content.slice(marker.length))?.[0] ?? ''
      const paddedColumn = columnAfter(padding, contentColumn - 1)
      // Wider padding is code inside the item, which starts after one space.
      const textColumn = padding && paddedColumn - contentColumn < 4 ? paddedColumn : contentColumn
      open.push({ indent, column, contentColumn, textColumn, canonicalColumn, parent })
    }
    const item = open.at(-1)
    if (item && (marker || inFence || column >= item.contentColumn)) {
      lists.at(-1)!.push([line, item])
    }
  }
  return lists
}

function sourceIndent(item: Item, indents: ReadonlyMap<number, string>): string {
  const { column, parent } = item
  const known = item.sourceIndent ?? indents.get(column)
  if (known !== undefined || !parent) {
    return known ?? ''
  }
  // The first item on a deeper level goes in as far as its parent did, if that is far enough.
  const parentIndent = sourceIndent(parent, indents)
  const step = parent.parent ? parentIndent.slice(sourceIndent(parent.parent, indents).length) : ''
  const width = column - parent.column
  const stepWidth = step[0] === '\t' ? step.length * 4 : step.length
  item.sourceIndent = parentIndent + (stepWidth >= width ? step : ' '.repeat(width))
  return item.sourceIndent
}

/** Whether each item lands under the text of every source item on its parent's level: GitHub reads one that is too
 *  shallow as a sibling, and one that is too deep as text. */
function fitsParents(list: List, sourceList: List, indents: ReadonlyMap<number, string>): boolean {
  const textColumns = new Map<number, { min: number; max: number }>()
  for (const [, { canonicalColumn, textColumn }] of sourceList) {
    const range = textColumns.get(canonicalColumn)
    if (!range) {
      textColumns.set(canonicalColumn, { min: textColumn, max: textColumn })
    } else {
      range.min = Math.min(range.min, textColumn)
      range.max = Math.max(range.max, textColumn)
    }
  }
  return list.every(([, item]) => {
    const { parent } = item
    if (!parent) {
      return true
    }
    const newText =
      columnAfter(sourceIndent(parent, indents)) + parent.contentColumn - parent.column
    // The parent may be a new item, which gets one space after its marker.
    const { min, max } = textColumns.get(parent.column) ?? { min: newText, max: newText }
    const column = columnAfter(sourceIndent(item, indents))
    return column >= Math.max(max, newText) && column < Math.min(min, newText) + 4
  })
}

/** The serializer starts lists at the margin and nests them by the width of the marker. Indents the lists of canonical
 *  texts like their source, so that a new item lands in its list. Null when they are alike or cannot be matched. */
export function matchListIndents(source: string, canonicals: readonly string[]): string[] | null {
  const sourceLists = findLists(source.split('\n'))
  const sourceIndents = sourceLists.map((list) => {
    const indents = new Map<number, string>()
    for (const [, { canonicalColumn, indent }] of list) {
      if (!indents.has(canonicalColumn)) {
        indents.set(canonicalColumn, indent)
      }
    }
    return indents
  })
  const isCanonical = sourceIndents.every((indents) =>
    [...indents].every(([column, indent]) => indent === ' '.repeat(column))
  )
  const texts = isCanonical ? [] : canonicals.map((canonical) => canonical.split('\n'))
  const lists = texts.map(findLists)
  if (isCanonical || lists.some(({ length }) => length !== sourceIndents.length)) {
    return null
  }
  const fits = lists.every((text) =>
    text.every((list, index) => fitsParents(list, sourceLists[index], sourceIndents[index]))
  )
  if (!fits) {
    return null
  }
  return texts.map((lines, text) => {
    for (const [index, list] of lists[text].entries()) {
      for (const [line, item] of list) {
        lines[line] = sourceIndent(item, sourceIndents[index]) + lines[line].slice(item.column)
      }
    }
    return lines.join('\n')
  })
}
