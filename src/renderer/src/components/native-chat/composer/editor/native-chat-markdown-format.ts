import { tableEdit, type TableOperation } from './native-chat-markdown-table-edits'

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
  | 'quote'
  | 'link'
  | 'codeBlock'
  | 'horizontalRule'
  | 'table'
  | 'tableInsertRowAbove'
  | 'tableInsertRowBelow'
  | 'tableInsertColumnLeft'
  | 'tableInsertColumnRight'
  | 'tableDeleteRow'
  | 'tableDeleteColumn'
  | 'tableDelete'
  | 'clearFormatting'

/** Replaces text in [from, to) with `insert`, then selects [selectionStart, selectionEnd). */
export type MarkdownFormatEdit = {
  from: number
  to: number
  insert: string
  selectionStart: number
  selectionEnd: number
}

type WrapCommand = 'bold' | 'italic' | 'strike' | 'inlineCode'
type LinePrefixCommand = 'bulletList' | 'numberedList' | 'quote'
type TableCommand = Extract<MarkdownFormatCommand, `table${string}`>

const WRAP_MARKERS: Record<WrapCommand, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  inlineCode: '`'
}

const TABLE_OPERATIONS: Record<Exclude<TableCommand, 'table'>, TableOperation> = {
  tableInsertRowAbove: 'insertRowAbove',
  tableInsertRowBelow: 'insertRowBelow',
  tableInsertColumnLeft: 'insertColumnLeft',
  tableInsertColumnRight: 'insertColumnRight',
  tableDeleteRow: 'deleteRow',
  tableDeleteColumn: 'deleteColumn',
  tableDelete: 'deleteTable'
}

const HEADING_MARKER = /^#{1,6} /
const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^(\s*)[-*+] /,
  numberedList: /^(\s*)\d+\. /,
  quote: /^(\s*)> /
}

const ANY_LINE_PREFIX = /^(\s*)(?:[-*+]|\d+\.|>) /
const LINK = /\[([^\]]*)\]\([^)]*\)/g
const PAIRED_MARKER = /(\*\*|~~|`)(.+?)\1/g
const ITALIC = /\*(.+?)\*/g
const TABLE_LABEL = 'Column 1'
const LINK_TARGET = 'https://'

function edit(
  from: number,
  to: number,
  insert: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownFormatEdit {
  return { from, to, insert, selectionStart, selectionEnd }
}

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
  command: Exclude<TableCommand, 'table'>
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

type LineBlock = { start: number; end: number; lines: string[] }

function lineBlock(text: string, start: number, end: number): LineBlock {
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end
  const blockStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', probe)
  const blockEnd = newline === -1 ? text.length : newline
  return { start: blockStart, end: blockEnd, lines: text.slice(blockStart, blockEnd).split('\n') }
}

function transformLines(
  text: string,
  start: number,
  end: number,
  transform: (lines: string[]) => string[]
): MarkdownFormatEdit {
  const block = lineBlock(text, start, end)
  const next = transform(block.lines).join('\n')
  return edit(block.start, block.end, next, block.start, block.start + next.length)
}

function linePrefixMarker(command: LinePrefixCommand, index: number): string {
  if (command === 'bulletList') {
    return '- '
  }
  if (command === 'numberedList') {
    return `${index + 1}. `
  }
  return '> '
}

function toggleLinePrefix(command: LinePrefixCommand, lines: string[]): string[] {
  const pattern = LINE_PREFIX[command]
  if (lines.every((line) => pattern.test(line))) {
    return lines.map((line) => line.replace(pattern, '$1'))
  }
  return lines.map((line, index) => {
    const prefix = ANY_LINE_PREFIX.exec(line)
    const indent = prefix ? prefix[1] : /^\s*/.exec(line)![0]
    const rest = line.slice(prefix ? prefix[0].length : indent.length)
    return `${indent}${linePrefixMarker(command, index)}${rest}`
  })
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
    case 'quote':
      return transformLines(text, start, end, (lines) => toggleLinePrefix(command, lines))
    case 'link':
      return linkEdit(text, start, end)
    case 'codeBlock':
      return codeBlockEdit(text, start, end)
    case 'horizontalRule':
      return insertBlock(text, start, end, '---\n', 3, 0)
    case 'table': {
      const block = `| ${TABLE_LABEL} | Column 2 |\n| --- | --- |\n|   |   |\n`
      return insertBlock(text, start, end, block, 2, TABLE_LABEL.length)
    }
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
