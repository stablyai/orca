import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { THEMATIC_BREAK } from './rich-markdown-list-marker-style'

const MARKER = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/

type Item = {
  indent: string
  column: number
  contentColumn: number
  /** How far the text starts past `contentColumn`, when more than one space follows the marker. */
  padding: number
  /** Where the serializer writes this item. */
  canonicalColumn: number
  parent: Item | undefined
  depth: number
  /** Worked out once: each level asks for the two above it. */
  sourceIndent?: string
}
/** Each line that moves with an item, next to that item. A wrapped line stays in its paragraph at any indent. */
type List = [line: number, item: Item, isWrapped: boolean][]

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
    const mayWrap = !inFence && !marker && !afterBlankLine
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
      const gap = /^[ \t]+(?=\S)/.exec(content.slice(marker.length))?.[0] ?? ' '
      const width = columnAfter(gap, contentColumn - 1) - contentColumn
      // Wider padding is code inside the item, which starts after one space.
      const padding = width < 4 ? width : 0
      const depth = open.length
      open.push({ indent, column, contentColumn, padding, canonicalColumn, parent, depth })
    }
    const item = open.at(-1)
    if (item && (marker || inFence || column >= item.contentColumn)) {
      lists.at(-1)!.push([line, item, mayWrap && !fences.insideFence])
    }
  }
  return lists
}

/** `levels` has the first source item of each level, by the column where the serializer writes it. */
function sourceIndent(item: Item, levels: ReadonlyMap<number, Item>): string {
  const { column, parent } = item
  const known = item.sourceIndent ?? levels.get(column)?.indent
  if (known !== undefined || !parent) {
    return known ?? ''
  }
  // The first item on a deeper level goes in as far as its parent did, if that is far enough.
  const parentIndent = sourceIndent(parent, levels)
  const step = parent.parent ? parentIndent.slice(sourceIndent(parent.parent, levels).length) : ''
  const width = column - parent.column + (levels.get(parent.column)?.padding ?? 0)
  const stepWidth = step[0] === '\t' ? step.length * 4 : step.length
  item.sourceIndent = parentIndent + (stepWidth >= width ? step : ' '.repeat(width))
  return item.sourceIndent
}

/** Whether merged text has the list lines of the edit, each in an item as deep, and each item right under its parent's
 *  text: GitHub reads a line that is too shallow as outside its item, and an item that is too deep as text. */
export function nestsListsLikeEdit(merged: string, edited: string): boolean {
  const [lines, editedLines] = [merged, edited].map((text) => findLists(text.split('\n')).flat())
  // A table or rule right below text looks wrapped, but not in the edit: the serializer puts a blank line above it.
  return (
    nestAlike(lines, editedLines) || nestAlike(withoutWrapped(lines), withoutWrapped(editedLines))
  )
}

function withoutWrapped(lines: List): List {
  return lines.filter(([, , isWrapped]) => !isWrapped)
}

function nestAlike(lines: List, editedLines: List): boolean {
  return (
    lines.length === editedLines.length &&
    lines.every(([, { column, depth, parent }], index) => {
      const offset = parent ? column - parent.contentColumn - parent.padding : 0
      return depth === editedLines[index][1].depth && offset >= 0 && offset < 4
    })
  )
}

/** The serializer starts lists at the margin and nests them by the width of the marker. Indents the lists of canonical
 *  texts like their source, so that a new item lands in its list. Null when they are alike or cannot be matched. */
export function matchListIndents(
  source: string,
  canonicals: readonly string[],
  matchPadding: boolean
): string[] | null {
  const sourceLevels = findLists(source.split('\n')).map(
    (list) =>
      new Map(
        list
          .toReversed()
          .map(([, item]) => [item.canonicalColumn, matchPadding ? item : { ...item, padding: 0 }])
      )
  )
  const isCanonical = sourceLevels.every((levels) =>
    [...levels].every(([column, item]) => item.indent === ' '.repeat(column) && !item.padding)
  )
  const texts = isCanonical ? [] : canonicals.map((canonical) => canonical.split('\n'))
  const lists = texts.map(findLists)
  if (isCanonical || lists.some(({ length }) => length !== sourceLevels.length)) {
    return null
  }
  return texts.map((lines, text) => {
    for (const [index, list] of lists[text].entries()) {
      const levels = sourceLevels[index]
      for (const [line, item] of list) {
        const rest = lines[line].slice(item.column)
        // Below the marker line, everything starts where the item's text does.
        const padding = rest.startsWith(' ') ? (levels.get(item.column)?.padding ?? 0) : 0
        lines[line] = sourceIndent(item, levels) + ' '.repeat(padding) + rest
      }
    }
    return lines.join('\n')
  })
}
