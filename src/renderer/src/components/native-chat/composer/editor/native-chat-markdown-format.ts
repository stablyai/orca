import { lineBlock } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'
import { renderTableRow } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-tables'
import type { TextRange } from './native-chat-composer-input'
import { markdownNodes, shownText } from './markdown/native-chat-composer-markdown-syntax'
import { clearInlineEdit } from './native-chat-markdown-clear'
import { wrapEdit } from './native-chat-markdown-inline'
import { caretPlace, insideLine, linkLabel, pairTakesHold } from './native-chat-markdown-places'
import { tableEdit, type TableOperation } from './native-chat-markdown-table-edits'
import {
  edit,
  linePrefixEdit,
  transformLines,
  type MarkdownFormatEdit
} from './native-chat-markdown-line-prefix'
import {
  blockLines,
  headingStarts,
  literalValues,
  MARKS,
  RULES,
  unmarkableLines
} from './native-chat-markdown-literal-lines'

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

type TableCommand = Extract<MarkdownFormatCommand, `table${string}`>

const TABLE_OPERATIONS: Record<TableCommand, TableOperation> = {
  tableInsertRowAbove: 'insertRowAbove',
  tableInsertRowBelow: 'insertRowBelow',
  tableInsertColumnLeft: 'insertColumnLeft',
  tableInsertColumnRight: 'insertColumnRight',
  tableDeleteRow: 'deleteRow',
  tableDeleteColumn: 'deleteColumn',
  tableDelete: 'deleteTable'
}

// The quote and list markers a heading's hashes go after, and the indent after them, all of it: a
// line under a nested item's text is indented to that text. Code lines never get here. A marker
// alone at the end of its line opens an empty item.
const HEADING_LEAD =
  /^(?:[ \t]*(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(?:\[[ xX]\][ \t]+)?|$)))*[ \t]*/
const HEADING_MARKER = /^#{1,6}(?:[ \t]+|$)/
const HEADING_CLOSER = /(?:^|[ \t]+)#+[ \t]*$/
const TABLE_LABEL = 'Column'
const LINK_TARGET = 'https://'

/** A line's container markers, its heading level (0 for none) and its text without either. Hashes
 *  count only on a line the parser reads as a heading; elsewhere they are the line's text. */
function headingParts(
  line: string,
  heading: boolean
): { lead: string; level: number; body: string } {
  const lead = HEADING_LEAD.exec(line)![0]
  const rest = line.slice(lead.length)
  const marker = heading ? HEADING_MARKER.exec(rest) : null
  return marker
    ? {
        lead,
        level: marker[0].trim().length,
        body: rest.slice(marker[0].length).replace(HEADING_CLOSER, '')
      }
    : { lead, level: 0, body: rest }
}

/** The selected lines a heading can go on, with their numbers within the selection. */
function headingLines(text: string, start: number, end: number) {
  const block = lineBlock(text, start, end)
  const first = text.slice(0, block.start).split('\n').length - 1
  const nodes = markdownNodes(text)
  const skip = unmarkableLines(nodes)
  const headings = new Set(headingStarts(nodes))
  // A blank line, or an empty item, within a selection stays as it is.
  const empty = (line: string) => headingParts(line, false).body.trim() === ''
  const usable = new Set(
    block.lines.flatMap((line, index) =>
      skip.has(first + index) || (block.lines.length > 1 && empty(line)) ? [] : [index]
    )
  )
  const parts = (index: number) => headingParts(block.lines[index], headings.has(first + index))
  return { lines: block.lines, usable, parts, first, headings }
}

/** Sets the heading level of each selected line; level 0 is a paragraph. Repeating a level removes it. */
function headingEdit(text: string, start: number, end: number, level: number): MarkdownFormatEdit {
  const { lines, usable, parts, first, headings } = headingLines(text, start, end)
  const unchanged = edit(start, start, '', start, end)
  if (usable.size === 0) {
    return unchanged
  }
  const remove = level === 0 || [...usable].every((index) => parts(index).level === level)
  const marker = remove ? '' : `${'#'.repeat(level)} `
  // Hashes after a bare marker need a space between them.
  const pad = (lead: string) => (marker && /[^ \t>]$/.test(lead) ? ' ' : '')
  const next = lines.map((line, index) => {
    if (!usable.has(index)) {
      return line
    }
    const { lead, body } = parts(index)
    return `${lead}${pad(lead)}${marker}${body}`
  })
  const change = transformLines(text, start, end, () => next)
  // Without its hashes, `# ---` would be a rule and hide the heading's text; `# <div>` would be
  // block HTML; with them, a paragraph's indented second line would turn into code.
  const result = text.slice(0, change.from) + change.insert + text.slice(change.to)
  const [before, after] = [markdownNodes(text), markdownNodes(result)]
  const literal = literalValues(after, RULES) !== literalValues(before, RULES)
  // Only the selected lines change: `# a` over an empty `-` would turn into a's underline. Nor do
  // lists and quotes: `# b` on a lazy line would leave the item it went on with.
  const wanted = [...headings].filter((line) => !usable.has(line - first))
  wanted.push(...(remove ? [] : [...usable].map((index) => first + index)))
  const headed = `${wanted.sort()}` === `${headingStarts(after).sort()}`
  const held = blockLines(after) === blockLines(before)
  if (literal || !headed || !held || shownText(result) !== shownText(text)) {
    return unchanged
  }
  const index = text.slice(change.from, start).split('\n').length - 1
  if (start !== end || !usable.has(index)) {
    return change
  }
  // A bare caret keeps its place in the heading's text, which loses its hashes at both ends.
  const { lead, body } = parts(index)
  const oldStart = text.lastIndexOf('\n', start - 1) + 1
  const bodyAt = lines[index].indexOf(body, lead.length)
  const lineStart =
    change.from + next.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0)
  const offset = Math.min(Math.max(start - oldStart - bodyAt, 0), body.length)
  const caret = lineStart + lead.length + pad(lead).length + marker.length + offset
  return { ...change, selectionStart: caret, selectionEnd: caret }
}

function tableCommandEdit(
  text: string,
  start: number,
  end: number,
  command: TableCommand
): MarkdownFormatEdit {
  // Outside a table, or when the operation has no effect, the text and selection stay as they are;
  // so they do where a table gone from under a paragraph leaves an empty marker to underline it.
  const made = tableEdit(text, start, TABLE_OPERATIONS[command])
  const next = made && text.slice(0, made.from) + made.insert + text.slice(made.to)
  const headings = (source: string) => headingStarts(markdownNodes(source)).length
  return made && headings(next!) === headings(text) ? made : edit(start, start, '', start, end)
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
  const { usable, parts } = headingLines(text, start, end)
  const levels = new Set([...usable].map((index) => parts(index).level))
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
  const after = text.slice(end)
  // A blank line after it, or the text there would join the table as a row.
  const gap = after === '' || after.startsWith('\n') ? '\n' : '\n\n'
  return insertBlock(text, start, end, `${lines.join('\n')}${gap}`, 2, header[0].length)
}

function insertBlock(
  text: string,
  start: number,
  end: number,
  block: string,
  selectedOffset: number,
  selectedLength: number
): MarkdownFormatEdit {
  // Inside a code block the new block would only be code.
  if (cutsCode(text, start, end)) {
    return edit(start, start, '', start, end)
  }
  const prefix = blockPrefix(text, start)
  const selectionStart = start + prefix.length + selectedOffset
  return edit(start, end, `${prefix}${block}`, selectionStart, selectionStart + selectedLength)
}

function linkEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  if (start === end) {
    const [link, nodes] = [`[text](${LINK_TARGET})`, markdownNodes(text)]
    // Like a style's pair, the link goes after the line's markers and its item's indent.
    const at = caretPlace(text, start, nodes) ?? -1
    const next = markdownNodes(text.slice(0, at) + link + text.slice(at))
    // After a backslash, in a code span or a link's address, the brackets would be characters;
    // before indented code the link would end it, and above `---` it would make a heading.
    const kept = at >= 0 && literalValues(next, MARKS) === literalValues(nodes, MARKS)
    return kept && pairTakesHold(text, at, ['[', `](${LINK_TARGET})`], 'link')
      ? edit(at, at, link, at + 1, at + 5)
      : edit(start, start, '', start, end)
  }
  // On one line the link goes after the heading, list or quote markers.
  const nodes = markdownNodes(text)
  const [from, to] = text.slice(start, end).includes('\n')
    ? [start, end]
    : insideLine(text, start, end, nodes)
  const label = linkLabel(text.slice(from, Math.max(from, to)))
  const link = `[${label}](${LINK_TARGET})`
  const next = text.slice(0, from) + link + text.slice(to)
  // Inside code, or across blocks, the brackets would only be characters; a blank label shows
  // nothing to click, and across lines the link must not end HTML or code or make a heading.
  const after = markdownNodes(next)
  const linked = after.some(
    ({ type, position }) => type === 'link' && position!.start.offset === from
  )
  const same =
    label.trim() !== '' &&
    literalValues(after, MARKS) === literalValues(nodes, MARKS) &&
    blockLines(after, true) === blockLines(nodes, true)
  if (!linked || !same || shownText(next) !== shownText(text)) {
    return edit(start, start, '', start, end)
  }
  const targetStart = from + label.length + 3
  return edit(from, to, link, targetStart, targetStart + LINK_TARGET.length)
}

/** Whether new fences on the selected lines would cut into a code block: a fence inside one closes
 *  it, so fences go only around whole blocks. */
function cutsCode(text: string, start: number, end: number): boolean {
  const lineOf = (offset: number): number => text.slice(0, offset).split('\n').length - 1
  const first = lineOf(start)
  const last = lineOf(end > start && text[end - 1] === '\n' ? end - 1 : end)
  return markdownNodes(text).some(({ type, position }) => {
    if (type !== 'code') {
      return false
    }
    const open = position!.start.line - 1
    const close = position!.end.line - 1
    const source = text.slice(position!.start.offset, position!.end.offset)
    // An unclosed block holds its last line; a closed one ends at its closing fence.
    const closed = close > open && /(?:`{3,}|~{3,})[ \t]*$/.test(source)
    const inside = (line: number): boolean => open <= line && (line < close || !closed)
    return (inside(first) || inside(last)) && !(first <= open && last >= close)
  })
}

function codeBlockEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  if (cutsCode(text, start, end)) {
    return edit(start, start, '', start, end)
  }
  if (start === end) {
    return insertBlock(text, start, end, '```\n\n```\n', 4, 0)
  }
  return transformLines(text, start, end, (lines) => {
    // The fence is longer than any run of backticks that could close it from inside.
    const runs = lines.join('\n').match(/`{3,}/g) ?? []
    const fence = '`'.repeat(Math.max(2, ...runs.map((run) => run.length)) + 1)
    return [fence, ...lines, fence]
  })
}

/**
 * The composer edit a toolbar command makes to the markdown source. Positions are offsets into
 * `text`, so the caller applies the edit to the composer's text and keeps the rest untouched.
 */
export function markdownFormatEdit(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  command: MarkdownFormatCommand,
  pills: readonly TextRange[] = [],
  placeholder = false
): MarkdownFormatEdit {
  const start = Math.min(selectionStart, selectionEnd)
  const end = Math.max(selectionStart, selectionEnd)
  switch (command) {
    case 'bold':
    case 'italic':
    case 'strike':
    case 'inlineCode':
      return wrapEdit(text, start, end, command, placeholder)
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
      // The caret goes to the line after the rule: typed on its line, text would end it.
      return insertBlock(text, start, end, '---\n', 4, 0)
    case 'tableInsertRowAbove':
    case 'tableInsertRowBelow':
    case 'tableInsertColumnLeft':
    case 'tableInsertColumnRight':
    case 'tableDeleteRow':
    case 'tableDeleteColumn':
    case 'tableDelete':
      return tableCommandEdit(text, start, end, command)
    case 'clearFormatting':
      return clearInlineEdit(text, start, end, pills)
  }
}
