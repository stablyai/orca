import type { Root as HtmlRoot } from 'hast'
import type { Root, Table } from 'mdast'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { toMarkdown } from 'mdast-util-to-markdown'
import { visit } from 'unist-util-visit'
import type { VFile } from 'vfile'

export function tableMarkdown(table: Table, source: string): string {
  const start = table.position?.start.offset
  const end = table.position?.end.offset
  const bom = Number(source.startsWith('\uFEFF'))
  // A slice skips the first container prefix but keeps the ones on later lines.
  if (
    table.position?.start.column === 1 &&
    start !== undefined &&
    end !== undefined &&
    start >= 0 &&
    end > start &&
    end + bom <= source.length
  ) {
    return source.slice(start + bom, end + bom)
  }
  return toMarkdown(table, { extensions: [gfmToMarkdown()] }).trimEnd()
}

// Each streaming block has its own VFile. Match only parsed GFM nodes after raw HTML sanitization.
const tables = new WeakMap<VFile, Map<number, string>>()

export function remarkChatTables() {
  return (tree: Root, file: VFile): void => {
    visit(tree, 'table', (table) => {
      const line = table.position?.start.line
      if (!line) {
        return
      }
      const sources = tables.get(file) ?? new Map<number, string>()
      sources.set(line, tableMarkdown(table, String(file)))
      tables.set(file, sources)
    })
  }
}

export function rehypeChatTables() {
  return (tree: HtmlRoot, file: VFile): void => {
    const sources = tables.get(file)
    if (!sources) {
      return
    }
    visit(tree, 'element', (node) => {
      const line = node.position?.start.line
      if (node.tagName !== 'table' || !line) {
        return
      }
      const source = sources.get(line)
      if (source !== undefined) {
        node.properties.chatTableSource = source
      }
    })
  }
}

export function tableCsv(rows: string[][]): string {
  const escape = (cell: string): string => {
    const formula = /^[\t\r]/.test(cell) || /^[ \t]*[=+@-]/.test(cell)
    const value = formula && !/^[+-]?\d+(?:\.\d+)?$/.test(cell.trim()) ? `'${cell}` : cell
    return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
  }
  return `\uFEFF${rows.map((row) => row.map(escape).join(',')).join('\r\n')}`
}
