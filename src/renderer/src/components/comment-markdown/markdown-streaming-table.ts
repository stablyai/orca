import type { Root, TableCell, TableRow } from 'mdast'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import { hasLiteralMath, rereadMarkdownNode, shiftMarkdownPositions } from './markdown-block-tree'
import type { MarkdownBlock, MarkdownBlockSplit } from './markdown-top-level-blocks'

// Keep the common single-text cell on the direct path.
function readRow(row: TableRow, text: string): TableRow | undefined {
  const cells: TableCell[] = []
  for (const cell of row.children) {
    const child = cell.children[0]
    if (!child) {
      cells.push(cell)
      continue
    }
    if (cell.children.length !== 1 || child.type !== 'text' || !child.position) {
      const saved = rereadMarkdownNode(cell, text)
      if (!saved) {
        return
      }
      cells.push(saved)
      continue
    }
    const value = text.slice(child.position.start.offset, child.position.end.offset)
    if (value !== child.value) {
      return
    }
    cells.push({ ...cell, children: [{ ...child, value }] })
  }
  return { ...row, children: cells }
}

// GFM parses body cells independently of the header's width and alignment.
const TABLE_HEADER = '|x|\n|-|\n'

export function appendToTable(
  previous: MarkdownBlockSplit,
  source: string,
  math: boolean,
  parse: (source: string) => Root,
  base: number
): MarkdownBlockSplit | undefined {
  const last = previous.blocks.at(-1)
  const table = last?.tree?.children[0]
  if (
    !last ||
    table?.type !== 'table' ||
    table.position?.start.offset !== 0 ||
    table.children.length < 3 ||
    (previous.blocks.length > 1 && !previous.tailCutConfirmed) ||
    last.literalMath ||
    math !== (last.end !== undefined)
  ) {
    return
  }
  const open = table.children.at(-1)?.position?.start
  if (!open?.offset || open.column !== 1 || last.text[open.offset] !== '|') {
    return
  }
  // A pipe starts every new row. HTML or references may affect other blocks.
  const suffix = source.slice(last.start + open.offset)
  if (/\r|<|\n(?!\||$)/.test(suffix) || (suffix.includes('[') && suffix.includes(']:'))) {
    return
  }
  const text = base > 0 ? ownRetainedString(source.slice(last.start)) : source.slice(last.start)
  const rows: TableRow[] = []
  for (const row of table.children.slice(0, -1)) {
    const saved = readRow(row, text)
    if (!saved) {
      return
    }
    rows.push(saved)
  }
  const tree = parse(TABLE_HEADER + suffix)
  const parsed = tree.children[0]
  if (
    tree.children.length !== 1 ||
    parsed?.type !== 'table' ||
    parsed.position?.end.offset === undefined
  ) {
    return
  }
  shiftMarkdownPositions(parsed, TABLE_HEADER.length - open.offset, 3 - open.line)
  for (const row of parsed.children.slice(1)) {
    rows.push(readRow(row, text) ?? row)
  }
  const updated = {
    ...table,
    children: rows,
    position: { start: table.position.start, end: parsed.position.end }
  }
  const block: MarkdownBlock = {
    ...last,
    text,
    ...(math
      ? { end: last.start + parsed.position.end.offset, literalMath: hasLiteralMath(parsed) }
      : {}),
    tree: { type: 'root', children: [updated] }
  }
  return { ...previous, source, blocks: [...previous.blocks.slice(0, -1), block] }
}
