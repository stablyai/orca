import type { Command, JSONContent, MarkdownToken } from '@tiptap/core'
import { renderTableToMarkdown, Table, TableCell, TableHeader } from '@tiptap/extension-table'
import { isInTable, selectedRect } from '@tiptap/pm/tables'
import { createRawMarkdownAtomScan, matchRawMarkdownAtomAt } from '../raw-source/raw-markdown-html'
import { isEscapedAt } from '#shared/markdown/markdown-plain-delimiters'
import type { MarkdownCodeSpanScanner } from '#shared/markdown/markdown-code-span-runs'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '#shared/markdown/markdown-code-span-scanner'

import {
  ensureSpaceAfterLeadingCellCheckbox,
  parseTableCellInline
} from './rich-markdown-cell-checkbox'

const tokenizer = Table.config.markdownTokenizer
const baseParseMarkdown = Table.config.parseMarkdown

// Tiptap's own check of the delimiter row.
const TABLE_START = /^[^\n]*\n(?=[^\n]*\|)[ \t|:]*-[ \t|:-]*(?:\n|$)/

// NUL is the placeholder itself; Tiptap would collapse the non-ASCII spaces.
const SAVED_IN_CELL = /\0|[^\S\t\n\v\f\r ]/g
const SAVED_IN_ATOM = /[|\0]|[^\S\t\n\v\f\r ]/g
const CELL_PIPE = /(?<!\\)((?:\\\\)*)\|/g

function escapePlainCellPipes(markdown: string): string {
  return markdown.replace(CELL_PIPE, '$1\\|')
}

// GFM consumes one backslash at each cell pipe, so backticks can only preserve an even run.
const NEEDS_CODE_TAG = /(?:^|[^\\])(?:\\\\)*\\\|/

function encodeTableCode(text: string): string {
  return text.replace(/[^\S\v]|[\\|&<>`*+_~$[\]@.:]/g, (char) => `&#${char.charCodeAt(0)};`)
}

function renderCodeSpan(span: string, save: (value: string) => string): string {
  if (!NEEDS_CODE_TAG.test(span)) {
    return escapePlainCellPipes(span).replace(/\0| {2,}|[^\S \r\n]/g, save)
  }
  const fence = skipMarkdownBacktickRun(span, 0)
  const pad = span[fence] === ' ' && span.at(-fence - 1) === ' ' ? 1 : 0
  const body = encodeTableCode(span.slice(fence + pad, -fence - pad))
  return `<code>${body.replace(/\p{Cc}/gu, save)}</code>`
}

function restoreTableCode(tokens: MarkdownToken[] = []): MarkdownToken[] {
  if (!tokens.some((token) => token.raw?.includes('&#92;&#124;'))) {
    return tokens
  }
  const result: MarkdownToken[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const body = tokens[i + 1]
    const close = tokens[i + 2]
    if (
      token.type === 'rawMarkdownHtmlInline' &&
      token.text === '<code>' &&
      body?.type === 'text' &&
      body.raw &&
      close?.type === 'rawMarkdownHtmlInline' &&
      close.text === '</code>'
    ) {
      const text = body.raw.replace(/&#(\d{1,5});/g, (_, n) => String.fromCharCode(Number(n)))
      // Leave authored HTML alone unless it exactly matches the writer's fallback.
      if (NEEDS_CODE_TAG.test(text) && encodeTableCode(text) === body.raw) {
        result.push({ type: 'codespan', text })
        i += 2
        continue
      }
    }
    result.push(token.tokens ? { ...token, tokens: restoreTableCode(token.tokens) } : token)
  }
  return result
}

// Why: the reader hides raw-source atoms in envelopes before rows split, so their pipes must not get a backslash.
// Tiptap escapes every bare pipe left in a cell, so save an atom's pipes from it.
function renderCell(
  markdown: string,
  htmlSuperscriptLinks: boolean,
  save: (value: string) => string
): string {
  let result = ''
  let plainStart = 0
  let codeSpans: MarkdownCodeSpanScanner | undefined
  const atomScan = createRawMarkdownAtomScan(markdown, { htmlSuperscriptLinks })
  for (let i = 0; i < markdown.length; i += 1) {
    if (markdown[i] === '`' && !isEscapedAt(markdown, i)) {
      codeSpans ??= createMarkdownCodeSpanScanner(markdown)
      const end = codeSpans.findSpanEnd(i)
      if (end === null) {
        i = skipMarkdownBacktickRun(markdown, i) - 1
        continue
      }
      result += escapePlainCellPipes(markdown.slice(plainStart, i)).replace(SAVED_IN_CELL, save)
      result += renderCodeSpan(markdown.slice(i, end), save)
      plainStart = end
      i = end - 1
      continue
    }
    const atom = matchRawMarkdownAtomAt(markdown, i, atomScan)
    if (atom) {
      result += escapePlainCellPipes(markdown.slice(plainStart, i)).replace(SAVED_IN_CELL, save)
      result += markdown.slice(i, atom.end).replace(SAVED_IN_ATOM, save)
      plainStart = atom.end
      i = atom.end - 1
    }
  }
  return result + escapePlainCellPipes(markdown.slice(plainStart)).replace(SAVED_IN_CELL, save)
}

// Markdown has no merged cells: leave the places they cover empty so values keep their column.
function splitMergedCells(table: JSONContent): JSONContent {
  const rows = table.content ?? []
  const isMerged = ({ attrs }: JSONContent) => attrs?.colspan > 1 || attrs?.rowspan > 1
  if (!rows.some((row) => row.content?.some(isMerged))) {
    return table
  }
  const grid = rows.map((): JSONContent[] => [])
  const startColumns = new Set<number>()
  rows.forEach((row, top) => {
    let left = 0
    for (const cell of row.content ?? []) {
      while (grid[top][left]) {
        left += 1
      }
      const { colspan = 1, rowspan = 1 }: Record<string, number> = cell.attrs ?? {}
      for (const cells of grid.slice(top, top + rowspan)) {
        for (let column = left; column < left + colspan; column += 1) {
          cells[column] = { type: 'tableCell' }
        }
      }
      grid[top][left] = cell
      startColumns.add(left)
    }
  })
  const content = grid.map((cells, index) => ({
    ...rows[index],
    content: cells.filter((_, column) => startColumns.has(column))
  }))
  return { ...table, content }
}

function readSpan(cell: HTMLElement, name: 'colspan' | 'rowspan', max: number): number {
  const span = Math.trunc(Number(cell.getAttribute(name)))
  return span >= 1 ? Math.min(span, Math.max(1, max)) : 1
}

function widestRow(cell: HTMLElement): number {
  const rows = cell.closest('table')?.rows ?? []
  return Array.from(rows).reduce((widest, row) => Math.max(widest, row.cells.length), 0)
}

// Pasted spans can be any text or size, and the editor adds a real cell for every place they cover.
const spanAttributes = {
  colspan: {
    default: 1,
    parseHTML: (cell: HTMLElement) => {
      const span = readSpan(cell, 'colspan', 1000)
      return span > 100 ? Math.min(span, Math.max(100, widestRow(cell))) : span
    }
  },
  rowspan: {
    default: 1,
    parseHTML: (cell: HTMLElement) =>
      readSpan(cell, 'rowspan', cell.closest('table')?.rows.length ?? 1)
  }
}

export const richMarkdownTableCells = [TableHeader, TableCell].map((cell) =>
  cell.extend({
    addAttributes() {
      return { ...this.parent?.(), ...spanAttributes }
    }
  })
)

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

function preserveInsertedRowAlignment(
  addRow: () => Command,
  edge: 'top' | 'bottom'
): () => Command {
  return () => {
    const insert = addRow()
    return (props) => {
      const { state, dispatch, tr } = props
      if (!dispatch || !isInTable(state)) {
        return insert(props)
      }

      const rect = selectedRect(state)
      if (!insert(props)) {
        return false
      }

      const table = tr.doc.nodeAt(rect.tableStart - 1)
      const rowIndex = rect[edge]
      const row = table?.maybeChild(rowIndex)
      const header = rect.table.firstChild
      // A full set of cells in each row gives a one-to-one match by logical column.
      if (!table || row?.childCount !== rect.map.width || header?.childCount !== rect.map.width) {
        return true
      }

      let rowStart = rect.tableStart + 1
      for (let index = 0; index < rowIndex; index++) {
        rowStart += table.child(index).nodeSize
      }
      row.forEach((_cell, offset, column) => {
        const headerCell = header.child(column)
        if (headerCell.type.spec.tableRole === 'header_cell' && headerCell.attrs.align != null) {
          tr.setNodeAttribute(rowStart + offset, 'align', headerCell.attrs.align)
        }
      })
      return true
    }
  }
}

const RichMarkdownTable = Table.extend({
  addCommands() {
    const commands = this.parent?.() ?? {}
    if (!commands.addRowBefore || !commands.addRowAfter) {
      return commands
    }
    return {
      ...commands,
      addRowBefore: preserveInsertedRowAlignment(commands.addRowBefore, 'top'),
      addRowAfter: preserveInsertedRowAlignment(commands.addRowAfter, 'bottom')
    }
  },
  parseMarkdown(token, helpers) {
    if (!baseParseMarkdown) {
      return helpers.createNode('table')
    }
    return baseParseMarkdown.call(this, token, {
      ...helpers,
      parseInline: (tokens) => parseTableCellInline(restoreTableCode(tokens), helpers)
    })
  },
  markdownTokenizer:
    tokenizer && typeof tokenizer !== 'function'
      ? {
          ...tokenizer,
          // Tiptap splits the rest of the document into lines here, so rule out a table first.
          tokenize(source, tokens, lexer) {
            if (!TABLE_START.test(source)) {
              return undefined
            }
            const token = tokenizer.tokenize(source, tokens, lexer)
            if (!token || token.type !== 'table' || !token.raw || !Array.isArray(token.rows)) {
              return token
            }

            // Tiptap can count the trailing newline as an extra row and swallow the next block.
            let end = 0
            for (let line = 0; line < token.rows.length + 2; line++) {
              const newline = token.raw.indexOf('\n', end)
              if (newline === -1) {
                return token
              }
              end = newline + 1
            }
            return end < token.raw.length ? { ...token, raw: token.raw.slice(0, end) } : token
          },
          start(source) {
            const firstEnd = source.indexOf('\n')
            if (firstEnd === -1) {
              return -1
            }
            const secondEnd = source.indexOf('\n', firstEnd + 1)
            // Upstream tests only two lines, but splits the entire remaining document.
            const prefix = secondEnd === -1 ? source : source.slice(0, secondEnd)
            return typeof tokenizer.start === 'function' ? tokenizer.start(prefix) : -1
          }
        }
      : tokenizer
})

export function createRichMarkdownTable(htmlSuperscriptLinks: boolean) {
  // configure() first so extend() does not link this per-editor child onto the shared module extension.
  return RichMarkdownTable.configure({ resizable: false }).extend({
    renderMarkdown(node, h) {
      // Tiptap collapses whitespace before padding columns. Include literal NULs in the same order.
      let original = ''
      const save = (text: string) => {
        original += text
        return '\0'.repeat(text.length)
      }
      const table = renderTableToMarkdown(splitMergedCells(node), {
        ...h,
        renderChildren: (nodes, separator) => {
          // Tiptap passes each block of a multi-block cell bare, which renders a list's items without the list.
          const isBareList = !Array.isArray(nodes) && LIST_TYPES.has(nodes.type ?? '')
          const markdown = ensureSpaceAfterLeadingCellCheckbox(
            nodes,
            h.renderChildren(isBareList ? [nodes] : nodes, separator)
          )
          return markdown.includes('|') ||
            (markdown.includes('`') && /  |[^\S \r\n]/.test(markdown))
            ? renderCell(markdown, htmlSuperscriptLinks, save)
            : markdown.replace(SAVED_IN_CELL, save)
        }
      })
      let index = 0
      return original ? table.replace(/\0/g, () => original[index++]) : table
    }
  })
}
