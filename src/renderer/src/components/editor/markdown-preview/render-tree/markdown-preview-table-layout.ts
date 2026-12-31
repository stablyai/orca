import type { Element, ElementContent, Root } from 'hast'
import { SKIP, visitParents } from 'unist-util-visit-parents'
import { getMarkdownPreviewTreeText } from './markdown-preview-tree-content'

const COLUMN_MIN_CH = 6
const COLUMN_MAX_CH = 20
// Images have no text to measure; automatic layout widens this floor, so badge columns can stay small.
const IMAGE_COLUMN_MIN_CH = 10
// 14px cell padding on both sides plus borders.
const COLUMN_CHROME_PX = 30
const TARGET_LINES = 2
// Header cells render in bold uppercase.
const HEADER_SCALE = 1.2
// Room for inline-code padding and letters wider than `ch`.
const WORD_SCALE = 1.2
// Many UI fonts draw capitals well past `ch`, so WARN would lose its last letter.
const CAPITAL_UNITS = 1.2

function isWideCodeUnit(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

// Surrogate pairs count as two units, which is also their width for CJK extensions and emoji.
function visualUnits(text: string): number {
  let units = 0
  for (let index = 0; index < text.length; index += 1) {
    units += isWideCodeUnit(text.charCodeAt(index)) ? 2 : 1
  }
  return units
}

function cellText(cell: Element): string {
  return getMarkdownPreviewTreeText(cell, false)
    .trim()
    .slice(0, COLUMN_MAX_CH * TARGET_LINES)
    .replace(/\s+/g, ' ')
}

/** Width of the longest run the browser can't wrap; wide characters, also CJK pairs, wrap anywhere. */
function longestWordUnits(cell: Element): number {
  let longest = 0
  let word = 0
  const visit = (node: ElementContent): void => {
    if (node.type === 'element') {
      if (node.tagName === 'br') {
        word = 0
      }
      node.children.forEach(visit)
    } else if (node.type === 'text') {
      for (let index = 0; index < node.value.length && longest < COLUMN_MAX_CH; index += 1) {
        const code = node.value.charCodeAt(index)
        const pair = code >= 0xd840 && code <= 0xd8bf
        const wide = pair || isWideCodeUnit(code)
        index += pair ? 1 : 0
        if (wide || code === 0x20 || (code >= 0x09 && code <= 0x0d)) {
          word = 0
          longest = Math.max(longest, wide ? 2 : 0)
        } else {
          word += code >= 0x41 && code <= 0x5a ? CAPITAL_UNITS : 1
          longest = Math.max(longest, word)
        }
      }
    }
  }
  visit(cell)
  return longest
}

function columnWidth(header: string, body: string[]): number {
  const units = body
    .map(visualUnits)
    .filter((value) => value > 0)
    .sort((left, right) => left - right)
  const typical = units[Math.ceil((units.length - 1) * 0.75)] ?? 0
  const headerUnits = visualUnits(header) * HEADER_SCALE
  const headerWord = Math.max(...header.split(' ').map(visualUnits)) * HEADER_SCALE
  const readable = Math.max(
    COLUMN_MIN_CH,
    headerWord,
    headerUnits / TARGET_LINES,
    typical / TARGET_LINES
  )
  // A column never needs more than its longest cell on one line, so short ones stay narrow.
  return Math.ceil(Math.min(COLUMN_MAX_CH, readable, Math.max(headerUnits, units.at(-1) ?? 0)))
}

function hasImage(node: Element): boolean {
  return node.children.some(
    (child) => child.type === 'element' && (child.tagName === 'img' || hasImage(child))
  )
}

function rowCells(row: Element): Element[] {
  return row.children.filter(
    (cell): cell is Element =>
      cell.type === 'element' && (cell.tagName === 'th' || cell.tagName === 'td')
  )
}

/** Readable width per column in `ch`, or null when the rows don't form a plain grid.
 *  Fixed layouts ignore image and word sizes, so those columns get their room here. */
export function markdownPreviewColumnWidths(
  rows: Element[],
  layout: 'auto' | 'fixed'
): number[] | null {
  const [header, ...body] = rows.map(rowCells)
  if (
    !header?.length ||
    [header, ...body].some(
      (cells) =>
        cells.length !== header.length ||
        cells.some(({ properties }) => properties.colSpan || properties.rowSpan !== undefined)
    )
  ) {
    return null
  }
  const imageWidth = layout === 'fixed' ? COLUMN_MAX_CH : IMAGE_COLUMN_MIN_CH
  return header.map((cell, index) => {
    const columnCells = body.map((cells) => cells[index])
    const width = columnWidth(cellText(cell), columnCells.map(cellText))
    const imageFloor = hasImage(cell) || columnCells.some(hasImage) ? imageWidth : 0
    const wordFloor =
      layout === 'fixed'
        ? columnCells.reduce((units, bodyCell) => Math.max(units, longestWordUnits(bodyCell)), 0) *
          WORD_SCALE
        : 0
    return Math.max(width, imageFloor, Math.min(COLUMN_MAX_CH, Math.ceil(wordFloor)))
  })
}

export function markdownPreviewColumnSize(widths: number[]): string {
  const ch = widths.reduce((total, width) => total + width, 0)
  return `calc(${ch}ch + ${widths.length * COLUMN_CHROME_PX}px)`
}

function tableRows(table: Element): Element[] {
  return table.children.flatMap((child) => {
    if (child.type !== 'element') {
      return []
    }
    return child.tagName === 'tr'
      ? [child]
      : child.children.filter(
          (row): row is Element => row.type === 'element' && row.tagName === 'tr'
        )
  })
}

/** Gives table columns a readable minimum; the stylesheet applies it, so exports keep fitting the page. */
export function rehypeMarkdownPreviewColumnWidths() {
  return (tree: Root): void => {
    visitParents(tree, 'element', (table) => {
      if (table.tagName !== 'table') {
        return undefined
      }
      const rows = tableRows(table)
      const widths = markdownPreviewColumnWidths(rows, 'auto')
      const lastRow = rows.at(-1)
      if (widths && lastRow) {
        // Body cells share the font `ch` was measured for; header cells use a smaller one.
        for (const [index, cell] of rowCells(lastRow).entries()) {
          cell.properties.style = `--md-column-min: ${markdownPreviewColumnSize([widths[index]])}`
        }
      }
      return SKIP
    })
  }
}
