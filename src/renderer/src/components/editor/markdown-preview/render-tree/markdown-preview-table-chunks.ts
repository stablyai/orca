import type { Element, RootContent } from 'hast'
import type { Point } from 'unist'
import {
  markdownPreviewColumnSize,
  markdownPreviewColumnWidths
} from './markdown-preview-table-layout'
import {
  countMarkdownPreviewNodes,
  getMarkdownPreviewTreeText,
  isMarkdownPreviewBlockTooLarge
} from './markdown-preview-tree-content'

function elements(node: Element): Element[] | null {
  const children: Element[] = []
  for (const child of node.children) {
    if (child.type === 'element') {
      children.push(child)
    } else if (child.type !== 'text' || child.value.trim()) {
      return null
    }
  }
  return children
}

type PlainTable = {
  head: Element
  headerRow: Element
  headerCells: Element[]
  body: Element
  rows: Element[]
}

/** The parts of a table that can be cut between rows: one header row, equally long rows, no spans, no own attributes. */
function readPlainTable(table: Element): PlainTable | null {
  const sections = elements(table)
  if (!sections || sections.length !== 2) {
    return null
  }
  const [head, body] = sections
  if (head.tagName !== 'thead' || body.tagName !== 'tbody') {
    return null
  }
  if (
    [table, body].some((section) => Object.keys(section.properties).some((key) => key !== 'id'))
  ) {
    return null
  }
  const headers = elements(head)
  const rows = elements(body)
  if (!headers || headers.length !== 1 || !rows?.length) {
    return null
  }
  const headerRow = headers[0]
  const headerCells = elements(headerRow)
  if (!headerCells?.length) {
    return null
  }
  for (const row of [...headers, ...rows]) {
    if (!isPlainRow(row, headerCells.length)) {
      return null
    }
  }
  return { head, headerRow, headerCells, body, rows }
}

function isPlainRow(row: Element, cellCount: number): boolean {
  const cells = elements(row)
  return Boolean(
    row.tagName === 'tr' &&
    row.position &&
    cells?.length === cellCount &&
    cells.every(
      (cell) =>
        ['th', 'td'].includes(cell.tagName) &&
        cell.properties.rowSpan === undefined &&
        !cell.properties.colSpan
    )
  )
}

const MAX_CHUNK_NODES = 512
const MAX_CHUNK_CHARACTERS = 8192

/** Rows per chunk. The first chunk also holds the header, and no rows at all if the first row doesn't fit beside it. */
function groupTableRows(head: Element, rows: Element[]): Element[][] {
  const groups: Element[][] = []
  let group: Element[] = []
  let nodes = countMarkdownPreviewNodes({ children: [head] }, MAX_CHUNK_NODES)
  let characters = getMarkdownPreviewTreeText(head).length
  const startNextGroup = (): void => {
    groups.push(group)
    group = []
    nodes = 0
    characters = 0
  }
  if (
    nodes + countMarkdownPreviewNodes({ children: [rows[0]] }, MAX_CHUNK_NODES) > MAX_CHUNK_NODES ||
    characters + getMarkdownPreviewTreeText(rows[0]).length > MAX_CHUNK_CHARACTERS
  ) {
    startNextGroup()
  }
  for (const [rowIndex, row] of rows.entries()) {
    const rowNodes = countMarkdownPreviewNodes({ children: [row] }, MAX_CHUNK_NODES)
    const rowCharacters = getMarkdownPreviewTreeText(row).length
    if (
      group.length &&
      (rowIndex % 8 === 0 ||
        nodes + rowNodes > MAX_CHUNK_NODES ||
        characters + rowCharacters > MAX_CHUNK_CHARACTERS)
    ) {
      startNextGroup()
    }
    group.push(row)
    nodes += rowNodes
    characters += rowCharacters
  }
  groups.push(group)
  return groups
}

/** Where a first chunk without rows ends: right before the first row. */
function headerChunkEnd({ head, rows }: PlainTable): Point | undefined {
  const headerEnd = head.position?.end
  const firstRowStart = rows[0].position?.start
  return headerEnd && firstRowStart && firstRowStart.line > headerEnd.line
    ? { line: firstRowStart.line - 1, column: 1 }
    : headerEnd
}

function tableColgroup(columnWidths: number[]): Element {
  return {
    type: 'element',
    tagName: 'colgroup',
    properties: {},
    children: columnWidths.map((width) => ({
      type: 'element',
      tagName: 'col',
      properties: { style: `width: ${markdownPreviewColumnSize([width])}` },
      children: []
    }))
  }
}

function tableChunkProperties(
  table: Element,
  columnWidths: number[],
  ariaLabel: string,
  place: { isFirst: boolean; isLast: boolean }
): Element['properties'] {
  const properties = { ...table.properties }
  if (!place.isFirst) {
    delete properties.id
  }
  properties.dataPreviewTableStart = place.isFirst
  properties.dataPreviewTableEnd = place.isLast
  properties.dataPreviewTableKey = table.position?.start.offset
  properties.style = `table-layout: fixed; width: 100%; min-width: ${markdownPreviewColumnSize(columnWidths)}`
  properties.ariaLabel = ariaLabel
  return properties
}

export function splitMarkdownPreviewTable(node: RootContent): RootContent[] {
  if (
    node.type !== 'element' ||
    node.tagName !== 'table' ||
    !isMarkdownPreviewBlockTooLarge(node)
  ) {
    return [node]
  }
  const plain = readPlainTable(node)
  if (!plain) {
    return [node]
  }
  const { head, headerRow, headerCells, body, rows } = plain
  const groups = groupTableRows(head, rows)
  const columnLabel = headerCells
    .map((cell) => getMarkdownPreviewTreeText(cell))
    .join(', ')
    .slice(0, 512)
  const firstBodyGroup = groups.findIndex((groupRows) => groupRows.length > 0)
  const headerEnd = headerChunkEnd(plain)
  const columnWidths = markdownPreviewColumnWidths([headerRow, ...rows], 'fixed')
  if (!columnWidths) {
    return [node]
  }
  let rowOffset = 0
  return groups.map((groupRows, index) => {
    const isFirst = index === 0
    const properties = tableChunkProperties(node, columnWidths, columnLabel, {
      isFirst,
      isLast: index === groups.length - 1
    })
    const colgroup = tableColgroup(columnWidths)
    const chunkRows = groupRows.map((row, rowIndex) => ({
      ...row,
      properties: { ...row.properties, dataPreviewTableRowEven: (rowOffset + rowIndex) % 2 === 1 }
    }))
    rowOffset += groupRows.length
    const start = isFirst ? node.position?.start : groupRows[0].position?.start
    const end = groupRows.at(-1)?.position?.end ?? headerEnd
    return {
      ...node,
      properties,
      position: start && end ? { start, end } : undefined,
      children: [
        colgroup,
        ...(isFirst ? [head] : []),
        ...(chunkRows.length
          ? [
              {
                ...body,
                properties:
                  index === firstBodyGroup
                    ? body.properties
                    : { ...body.properties, id: undefined },
                position: undefined,
                children: chunkRows
              }
            ]
          : [])
      ]
    }
  })
}
