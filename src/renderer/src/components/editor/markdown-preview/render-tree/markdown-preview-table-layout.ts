import type { Element, ElementContent, Root, RootContent } from 'hast'

export const MARKDOWN_PREVIEW_COLUMN_MIN_CH = 6
export const MARKDOWN_PREVIEW_COLUMN_MAX_CH = 42
export const MARKDOWN_PREVIEW_COLUMN_CHROME_PX = 30
export const MARKDOWN_PREVIEW_COLUMN_MIN_PX = 48
export const MARKDOWN_PREVIEW_COLUMN_MAX_PX = 960

const HEADER_LINES = 2
const BODY_LINES = 2

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x2fffd) ||
    (code >= 0x30000 && code <= 0x3fffd)
  )
}

function visualUnits(text: string): number {
  let units = 0
  for (const char of text) {
    units += isWideCodePoint(char.codePointAt(0) ?? 0) ? 2 : 1
  }
  return units
}

function normalizeCellText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

// Why: a 100% width table wraps CJK per character; size columns for two lines of typical text and scroll the rest.
export function layoutMarkdownPreviewTableColumns(
  columns: readonly (readonly string[])[]
): number[] {
  return columns.map((cells) => {
    const [header = '', ...body] = cells
    const headerCh = Math.ceil(visualUnits(normalizeCellText(header)) / HEADER_LINES)
    const bodyUnits = body
      .map((cell) => visualUnits(normalizeCellText(cell)))
      .filter((units) => units > 0)
      .sort((left, right) => left - right)
    const typical =
      bodyUnits.length === 0 ? 0 : bodyUnits[Math.floor((bodyUnits.length - 1) * 0.75)]
    const bodyCh = typical === 0 ? 0 : Math.ceil(typical / BODY_LINES)
    return clamp(
      Math.max(headerCh, bodyCh, MARKDOWN_PREVIEW_COLUMN_MIN_CH),
      MARKDOWN_PREVIEW_COLUMN_MIN_CH,
      MARKDOWN_PREVIEW_COLUMN_MAX_CH
    )
  })
}

export function markdownPreviewColumnSize(ch: number): string {
  return `calc(${ch}ch + ${MARKDOWN_PREVIEW_COLUMN_CHROME_PX}px)`
}

export function markdownPreviewTableSize(widths: readonly number[]): string {
  const sum = widths.reduce((total, width) => total + width, 0)
  const chrome = widths.length * MARKDOWN_PREVIEW_COLUMN_CHROME_PX
  return `calc(${sum}ch + ${chrome}px)`
}

export function resizeMarkdownPreviewColumn(
  widths: readonly number[],
  index: number,
  next: number
): number[] {
  return widths.map((width, column) =>
    column === index
      ? clamp(Math.round(next), MARKDOWN_PREVIEW_COLUMN_MIN_PX, MARKDOWN_PREVIEW_COLUMN_MAX_PX)
      : width
  )
}

function elementChildren(node: Element): Element[] {
  const children: Element[] = []
  for (const child of node.children) {
    if (child.type === 'element') {
      children.push(child)
    }
  }
  return children
}

function cellText(node: ElementContent): string {
  if (node.type === 'text') {
    return node.value
  }
  if (node.type !== 'element') {
    return ''
  }
  return node.children.map((child) => cellText(child)).join('')
}

function cellSpans(cell: Element): boolean {
  const columns = Number(cell.properties.colSpan ?? 1)
  const rows = Number(cell.properties.rowSpan ?? 1)
  return columns !== 1 || rows !== 1
}

function tableRows(table: Element): Element[] {
  const rows: Element[] = []
  for (const child of elementChildren(table)) {
    if (child.tagName === 'tr') {
      rows.push(child)
      continue
    }
    if (child.tagName === 'thead' || child.tagName === 'tbody' || child.tagName === 'tfoot') {
      for (const row of elementChildren(child)) {
        if (row.tagName === 'tr') {
          rows.push(row)
        }
      }
    }
  }
  return rows
}

function rowCells(row: Element): Element[] | null {
  const cells = elementChildren(row).filter(
    (cell) => cell.tagName === 'th' || cell.tagName === 'td'
  )
  if (cells.length === 0 || cells.some(cellSpans)) {
    return null
  }
  return cells
}

export function storedMarkdownPreviewColumnWidths(table: Element): number[] | null {
  const raw = table.properties.dataPreviewColumnWidths
  if (typeof raw !== 'string' || raw.length === 0) {
    return null
  }
  const widths = raw.split(' ').map(Number)
  if (widths.length === 0 || widths.some((width) => !Number.isInteger(width) || width <= 0)) {
    return null
  }
  return widths
}

export function markdownPreviewTableColumnWidths(table: Element): number[] | null {
  const stored = storedMarkdownPreviewColumnWidths(table)
  if (stored) {
    return stored
  }
  const rows = tableRows(table)
  const columns = rows.map(rowCells)
  const header = columns[0]
  if (!header || columns.some((cells) => !cells || cells.length !== header.length)) {
    return null
  }
  return layoutMarkdownPreviewTableColumns(
    header.map((_, index) => columns.map((cells) => cellText(cells?.[index] ?? header[index])))
  )
}

export function assignMarkdownPreviewTableKeys(tree: Root): void {
  let tableIndex = 0
  const visit = (node: Root | RootContent): void => {
    if (node.type === 'element' && node.tagName === 'table') {
      node.properties.dataPreviewTableKey = `table-${tableIndex}`
      tableIndex += 1
    }
    if ('children' in node) {
      for (const child of node.children) {
        visit(child)
      }
    }
  }
  visit(tree)
}

export function rehypeMarkdownPreviewTableKeys(): (tree: Root) => void {
  return assignMarkdownPreviewTableKeys
}

export function markdownPreviewTableWidthKey(
  table: Element | undefined,
  fileScope: string
): string {
  if (!table || !fileScope) {
    return ''
  }
  const identity = tableIdentityKey(table)
  if (!identity) {
    return ''
  }
  return `${fileScope}:${identity}`
}

function tableIdentityKey(table: Element): string {
  const raw = table.properties.dataPreviewTableKey ?? table.position?.start.line
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(raw)
  }
  if (typeof raw === 'string' && raw.length > 0) {
    return raw
  }
  return ''
}
