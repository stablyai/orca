import { renderTableRow } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-tables'
import { tableEdit, type TableOperation } from './native-chat-markdown-table-edits'
import {
  edit,
  lineBlock,
  linePrefixEdit,
  transformLines,
  type MarkdownFormatEdit
} from './native-chat-markdown-line-prefix'

export type { MarkdownFormatEdit }

/** The toolbar's commands: only what markdown can express. */
export type MarkdownFormatCommand =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'inlineCode'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'paragraph'
  | 'bulletList'
  | 'numberedList'
  | 'taskList'
  | 'quote'
  | 'link'
  | 'codeBlock'
  | 'horizontalRule'
  | 'tableInsertRowAbove'
  | 'tableInsertRowBelow'
  | 'tableInsertColumnLeft'
  | 'tableInsertColumnRight'
  | 'tableDeleteRow'
  | 'tableDeleteColumn'
  | 'tableDelete'
  | 'clearFormatting'

type WrapCommand = 'bold' | 'italic' | 'strike' | 'inlineCode'
type TableCommand = Extract<MarkdownFormatCommand, `table${string}`>

const WRAP_MARKERS: Record<WrapCommand, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  inlineCode: '`'
}

const TABLE_OPERATIONS: Record<TableCommand, TableOperation> = {
  tableInsertRowAbove: 'insertRowAbove',
  tableInsertRowBelow: 'insertRowBelow',
  tableInsertColumnLeft: 'insertColumnLeft',
  tableInsertColumnRight: 'insertColumnRight',
  tableDeleteRow: 'deleteRow',
  tableDeleteColumn: 'deleteColumn',
  tableDelete: 'deleteTable'
}

const HEADING_MARKER = /^#{1,6} /
const LINK = /\[([^\]]*)\]\([^)]*\)/g
const PAIRED_MARKER = /(\*\*|~~|`)(.+?)\1/g
const ITALIC = /\*(.+?)\*/g
const TABLE_LABEL = 'Column'
const LINK_TARGET = 'https://'

function runEnding(text: string, char: string): number {
  let count = 0
  for (let i = text.length - 1; i >= 0 && text[i] === char; i--) {
    count++
  }
  return count
}

function runStarting(text: string, char: string): number {
  let count = 0
  while (count < text.length && text[count] === char) {
    count++
  }
  return count
}

// A marker run must be exactly the marker's length, so "*" inside "**" is not italic.
function toggleWrap(text: string, start: number, end: number, marker: string): MarkdownFormatEdit {
  const selected = text.slice(start, end)
  const char = marker[0]
  const wrapped =
    runEnding(text.slice(0, start), char) === marker.length &&
    runStarting(text.slice(end), char) === marker.length
  if (wrapped) {
    return edit(
      start - marker.length,
      end + marker.length,
      selected,
      start - marker.length,
      end - marker.length
    )
  }
  if (
    selected.length >= marker.length * 2 &&
    selected.startsWith(marker) &&
    selected.endsWith(marker)
  ) {
    const inner = selected.slice(marker.length, selected.length - marker.length)
    return edit(start, end, inner, start, start + inner.length)
  }
  return edit(
    start,
    end,
    `${marker}${selected}${marker}`,
    start + marker.length,
    end + marker.length
  )
}

/** Sets the heading level of each selected line; level 0 is a paragraph. Repeating a level removes it. */
function headingEdit(text: string, start: number, end: number, level: number): MarkdownFormatEdit {
  return transformLines(text, start, end, (lines) => {
    const wanted = level === 0 ? null : `${'#'.repeat(level)} `
    const alreadyThere = wanted !== null && lines.every((line) => line.startsWith(wanted))
    return lines.map((line) => {
      const rest = line.replace(HEADING_MARKER, '')
      return wanted === null || alreadyThere ? rest : `${wanted}${rest}`
    })
  })
}

function tableCommandEdit(
  text: string,
  start: number,
  end: number,
  command: TableCommand
): MarkdownFormatEdit {
  // Outside a table, or when the operation has no effect, the text and selection stay as they are.
  return tableEdit(text, start, TABLE_OPERATIONS[command]) ?? edit(start, start, '', start, end)
}

/** A blank line before a block, so a rule or table is not read as part of the paragraph above. */
function blockPrefix(text: string, start: number): string {
  if (start === 0) {
    return ''
  }
  return text[start - 1] === '\n' ? '\n' : '\n\n'
}

/** The heading level all the selected lines share, 0 for plain lines; null when they differ. */
export function headingLevelAt(text: string, start: number, end: number): number | null {
  const levels = new Set(
    lineBlock(text, start, end).lines.map(
      (line) => HEADING_MARKER.exec(line)?.[0].trim().length ?? 0
    )
  )
  return levels.size === 1 ? [...levels][0] : null
}

/** A table of `columns` by `rows`, the header counting as a row, with its first cell selected. */
export function markdownTableInsert(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  columns: number,
  rows: number
): MarkdownFormatEdit {
  const header = Array.from({ length: columns }, (_, index) => `${TABLE_LABEL} ${index + 1}`)
  const lines = [
    renderTableRow(header),
    renderTableRow(header.map(() => '---')),
    ...Array<string>(rows - 1).fill(renderTableRow(header.map(() => '')))
  ]
  const start = Math.min(selectionStart, selectionEnd)
  const end = Math.max(selectionStart, selectionEnd)
  return insertBlock(text, start, end, `${lines.join('\n')}\n`, 2, header[0].length)
}

function clearInline(text: string): string {
  return text.replace(LINK, '$1').replace(PAIRED_MARKER, '$2').replace(ITALIC, '$1')
}

function insertBlock(
  text: string,
  start: number,
  end: number,
  block: string,
  selectedOffset: number,
  selectedLength: number
): MarkdownFormatEdit {
  const prefix = blockPrefix(text, start)
  const selectionStart = start + prefix.length + selectedOffset
  return edit(start, end, `${prefix}${block}`, selectionStart, selectionStart + selectedLength)
}

function linkEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  const selected = text.slice(start, end)
  if (selected === '') {
    const label = 'text'
    return edit(start, end, `[${label}](${LINK_TARGET})`, start + 1, start + 1 + label.length)
  }
  const targetStart = start + selected.length + 3
  return edit(
    start,
    end,
    `[${selected}](${LINK_TARGET})`,
    targetStart,
    targetStart + LINK_TARGET.length
  )
}

function codeBlockEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  if (start === end) {
    return insertBlock(text, start, end, '```\n\n```\n', 4, 0)
  }
  return transformLines(text, start, end, (lines) => ['```', ...lines, '```'])
}

/**
 * The composer edit a toolbar command makes to the markdown source. Positions are offsets into
 * `text`, so the caller applies the edit to the composer's text and keeps the rest untouched.
 */
export function markdownFormatEdit(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  command: MarkdownFormatCommand
): MarkdownFormatEdit {
  const start = Math.min(selectionStart, selectionEnd)
  const end = Math.max(selectionStart, selectionEnd)
  switch (command) {
    case 'bold':
    case 'italic':
    case 'strike':
    case 'inlineCode':
      return toggleWrap(text, start, end, WRAP_MARKERS[command])
    case 'heading1':
      return headingEdit(text, start, end, 1)
    case 'heading2':
      return headingEdit(text, start, end, 2)
    case 'heading3':
      return headingEdit(text, start, end, 3)
    case 'paragraph':
      return headingEdit(text, start, end, 0)
    case 'bulletList':
    case 'numberedList':
    case 'taskList':
    case 'quote':
      return linePrefixEdit(text, start, end, command)
    case 'link':
      return linkEdit(text, start, end)
    case 'codeBlock':
      return codeBlockEdit(text, start, end)
    case 'horizontalRule':
      return insertBlock(text, start, end, '---\n', 3, 0)
    case 'tableInsertRowAbove':
    case 'tableInsertRowBelow':
    case 'tableInsertColumnLeft':
    case 'tableInsertColumnRight':
    case 'tableDeleteRow':
    case 'tableDeleteColumn':
    case 'tableDelete':
      return tableCommandEdit(text, start, end, command)
    case 'clearFormatting': {
      const cleared = clearInline(text.slice(start, end))
      return edit(start, end, cleared, start, start + cleared.length)
    }
  }
}
