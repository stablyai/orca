// Upstream also reads letters and roman numerals as markers, which turns prose like "A. Smith" into a list.
export const ORDERED_LIST_MARKER_PATTERN = String.raw`\d+`

export const listCodeFence = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/
export const listThematicBreak = /^(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/
const heading = /^#{1,6}(?:\s|$)/
const bulletItem = /^[-+*]\s+/
const blockMath = /^\$\$/
// An HTML line as rich-markdown-source-transport writes it.
export const blockHtmlEnvelope = /^\[\[ORCA_RICH_MD:[a-f0-9]{32}:block-html:/
const paragraphInterrupters = [heading, bulletItem, listCodeFence, blockMath, listThematicBreak]

const orderedListMarker = new RegExp(`^(\\s*)(${ORDERED_LIST_MARKER_PATTERN})[.)]`)
const lineTerminator = /[\n\r\u2028\u2029]/

export type OrderedListItemLine = {
  indent: number
  number: number
  prefix: string
  content: string
}

/** Linear form of `^(\s*)(marker)[.)]\s+(.*)$` (no m flag), which backtracks quadratically on long
 *  whitespace: `\s+` may cross line terminators, `.*` may not. */
export function matchOrderedListItem(line: string): OrderedListItemLine | null {
  const marker = orderedListMarker.exec(line)
  if (!marker) {
    return null
  }
  const rest = line.slice(marker[0].length)
  const content = rest.trimStart()
  if (content.length === rest.length || lineTerminator.test(content)) {
    return null
  }
  return {
    indent: marker[1].length,
    number: Number.parseInt(marker[2], 10),
    prefix: line.slice(0, line.length - content.length),
    content
  }
}

export function expandColumns(text: string, startColumn = 0): number {
  let column = startColumn
  for (const char of text) {
    column = char === '\t' ? column + 4 - (column % 4) : column + 1
  }
  return column
}

// Marked's rule: tabs expand to 4-column stops; a gap wider than 4 means marker + 1.
export function getItemContentIndent(marker: string, gap: string): number {
  const markerEnd = expandColumns(marker)
  const contentStart = expandColumns(gap, markerEnd)
  return contentStart - markerEnd > 4 ? markerEnd + 1 : contentStart
}

export function interruptsLazyContinuation(line: string): boolean {
  return paragraphInterrupters.some((pattern) => pattern.test(line))
}

export function isListBlockContentLine(line: string): boolean {
  const text = line.trimStart()
  return (
    bulletItem.test(text) ||
    matchOrderedListItem(text) !== null ||
    heading.test(text) ||
    (listThematicBreak.test(text) && !text.startsWith('-')) ||
    text.startsWith('>') ||
    listCodeFence.test(text) ||
    blockMath.test(text) ||
    blockHtmlEnvelope.test(text)
  )
}
