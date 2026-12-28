import type { Root as HtmlRoot } from 'hast'
import type { Definition, Root, Table } from 'mdast'
import { gfmToMarkdown } from 'mdast-util-gfm'
import { mathToMarkdown } from 'mdast-util-math'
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
  return toMarkdown(table, { extensions: [gfmToMarkdown(), mathToMarkdown()] }).trimEnd()
}

function collectDefinitions(tree: Root): Map<string, Definition> {
  const definitions = new Map<string, Definition>()
  visit(tree, 'definition', (node) => {
    const id = node.identifier.toUpperCase()
    if (!definitions.has(id)) {
      definitions.set(id, node)
    }
  })
  return definitions
}

// Each streaming block has its own VFile. Match only parsed GFM nodes after raw HTML sanitization.
const tables = new WeakMap<VFile, Map<number, string>>()

export function remarkChatTables() {
  return (tree: Root, file: VFile): void => {
    let definitions: Map<string, Definition> | undefined
    visit(tree, 'table', (table) => {
      const line = table.position?.start.line
      if (!line) {
        return
      }
      const references = new Set<Definition>()
      visit(table, (node) => {
        if (node.type === 'linkReference' || node.type === 'imageReference') {
          definitions ??= collectDefinitions(tree)
          const definition = definitions.get(node.identifier.toUpperCase())
          if (definition) {
            references.add(definition)
          }
        }
      })
      const sources = tables.get(file) ?? new Map<number, string>()
      try {
        const markdown = tableMarkdown(table, String(file))
        const suffix = Array.from(references, (node) => toMarkdown(node).trimEnd()).join('\n')
        sources.set(line, suffix ? `${markdown}\n\n${suffix}` : markdown)
      } catch {
        // An unsupported extension node should disable only this table's toolbar.
        return
      }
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
