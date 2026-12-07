import type { Nodes } from 'mdast'
import { markdownNodes, shownText } from './markdown/native-chat-composer-markdown-syntax'
import { linesOf, withoutEmptyTasks } from './native-chat-markdown-literal-lines'

export type Range = [from: number, to: number]

// A quote marker, or a list marker with its checkbox, at the start of what is left of a line.
// A marker alone at the end of its line opens an empty item.
const LEAD_MARKER = /^[ \t]*(?:((?:[-*+]|\d{1,9}[.)])(?:[ \t]+(?:\[[ xX]\][ \t]+)?|$))|>)/

/** The quote and list markers, then the heading hashes, a line's inline style has to go after.
 *  Only as many list markers count as the parser starts items on the line; what follows the
 *  hashes is the heading's text, even where it looks like a marker. */
function lineLead(line: string, items: number): string {
  let lead = ''
  for (let left = items; ;) {
    const marker = LEAD_MARKER.exec(line.slice(lead.length))
    if (!marker || (marker[1] && left-- <= 0)) {
      break
    }
    lead += marker[0]
  }
  return lead + /^[ \t]*(?:#{1,6}[ \t]+)?/.exec(line.slice(lead.length))![0]
}

/** The part of a one-line range that emphasis may go around: past the line's block markers. */
export function insideLine(text: string, from: number, to: number, nodes: readonly Nodes[]): Range {
  const lineStart = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1
  const newline = text.indexOf('\n', lineStart)
  const line = text.slice(lineStart, newline === -1 ? text.length : newline)
  // `2. x` under a paragraph is the paragraph's text, not an item.
  const items = nodes.filter(
    ({ type, position }) =>
      type === 'listItem' &&
      position!.start.offset! >= lineStart &&
      position!.start.offset! <= lineStart + line.length
  ).length
  const lead = lineLead(line, items)
  // A heading's closing hashes are markers too.
  const closer = /#{1,6}[ \t]+$/.test(lead) ? (/[ \t]+#+[ \t]*$/.exec(line)?.[0].length ?? 0) : 0
  return [Math.max(from, lineStart + lead.length), Math.min(to, lineStart + line.length - closer)]
}

/** A table cell's text, inside its pipes and padding. Its children may carry no position. */
export function cellText(text: string, { position }: Nodes): Range {
  const from = position!.start.offset!
  const source = text.slice(from, position!.end.offset!)
  const lead = /^\|?[ \t]*/.exec(source)![0].length
  // A pipe after an odd run of backslashes is text; after an even run, the cell's closing pipe.
  const tail = /[ \t]*(?:(?<!(?:^|[^\\])\\(?:\\\\)*)\|[ \t]*)?$/.exec(source.slice(lead))![0].length
  return [from + lead, from + source.length - tail]
}

/** Where a bare caret's empty pair goes: past the line's markers, or inside the table cell that
 *  holds the caret; null on a table line outside every cell, such as its delimiter row. */
export function caretPlace(text: string, caret: number, nodes: readonly Nodes[]): number | null {
  const line = text.slice(0, caret).split('\n').length - 1
  if (!linesOf(nodes.filter(({ type }) => type === 'table')).has(line)) {
    return insideLine(text, caret, caret, nodes)[0]
  }
  const cell = nodes.find(
    ({ type, position }) =>
      type === 'tableCell' &&
      position!.start.line - 1 === line &&
      position!.start.offset! <= caret &&
      caret <= position!.end.offset!
  )
  if (!cell) {
    return null
  }
  const [from, to] = cellText(text, cell)
  return Math.min(Math.max(caret, from), Math.max(from, to))
}

/** Whether an empty pair added at a bare caret takes hold: a character typed there would show,
 *  and typed inside the pair would be the `type` of node the pair makes, with the rest of the
 *  message showing as before. In a link's address, a code span or past a heading's closing
 *  hashes, nothing typed shows as itself. */
export function pairTakesHold(
  text: string,
  at: number,
  [open, close]: readonly [string, string],
  type: Nodes['type']
): boolean {
  const typed = (inside: string): string => text.slice(0, at) + inside + text.slice(at)
  // An empty task row shows its box as text until its text is typed.
  const before = [shownText(text), shownText(withoutEmptyTasks(text, at, at))]
  const plain = shownText(typed('x'))
  // By code units, as `slice` counts them, so an emoji before the caret moves nothing.
  const shows = Array.from({ length: plain.length }, (_, index) => index).some(
    (index) =>
      plain[index] === 'x' && before.includes(plain.slice(0, index) + plain.slice(index + 1))
  )
  const paired = typed(`${open}x${close}`)
  return (
    shows &&
    shownText(paired) === plain &&
    markdownNodes(paired).some((node) => node.type === type && node.position!.start.offset === at)
  )
}

/** A bracket without a partner would end the label early, so it is escaped; pairs stay. */
export function linkLabel(text: string): string {
  const open: number[] = []
  const unmatched = new Set<number>()
  const code = markdownNodes(text).filter(({ type }) => type === 'inlineCode')
  // An escaped character is consumed with its backslash, so it opens and closes nothing.
  for (const match of text.matchAll(/\\[\s\S]|[[\]]/g)) {
    // In a code span a bracket is code: it ends nothing, and a backslash would show.
    const inCode = code.some(
      ({ position }) =>
        match.index >= position!.start.offset! && match.index < position!.end.offset!
    )
    if (inCode) {
      continue
    }
    if (match[0] === '[') {
      open.push(match.index)
    } else if (match[0] === ']' && open.pop() === undefined) {
      unmatched.add(match.index)
    }
  }
  const lone = new Set([...unmatched, ...open])
  const label = text.replace(/[[\]]/g, (bracket, at: number) =>
    lone.has(at) ? `\\${bracket}` : bracket
  )
  // A last backslash with no partner would escape the closing bracket.
  return /\\*$/.exec(text)![0].length % 2 === 1 ? `${label}\\` : label
}
