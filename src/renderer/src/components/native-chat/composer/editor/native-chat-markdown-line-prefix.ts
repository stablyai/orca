/** Replaces text in [from, to) with `insert`, then selects [selectionStart, selectionEnd). */
export type MarkdownFormatEdit = {
  from: number
  to: number
  insert: string
  selectionStart: number
  selectionEnd: number
}

export type LinePrefixCommand = 'bulletList' | 'numberedList' | 'taskList' | 'quote'

const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^(\s*)[-*+] (?!\[[ xX]\] )/,
  numberedList: /^(\s*)\d+[.)] /,
  taskList: /^(\s*)[-*+] \[[ xX]\] /,
  quote: /^(\s*)> /
}

const ANY_LINE_PREFIX = /^(\s*)(?:[-*+] (?:\[[ xX]\] )?|\d+[.)] |> )/
const NUMBERED_ITEM = /^[ \t]*(\d{1,9})[.)] /

const LINE_MARKERS: Record<Exclude<LinePrefixCommand, 'numberedList'>, string> = {
  bulletList: '- ',
  taskList: '- [ ] ',
  quote: '> '
}

export function edit(
  from: number,
  to: number,
  insert: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownFormatEdit {
  return { from, to, insert, selectionStart, selectionEnd }
}

type LineBlock = { start: number; end: number; lines: string[] }

/** The whole lines the selection touches. */
export function lineBlock(text: string, start: number, end: number): LineBlock {
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end
  const blockStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', probe)
  const blockEnd = newline === -1 ? text.length : newline
  return { start: blockStart, end: blockEnd, lines: text.slice(blockStart, blockEnd).split('\n') }
}

export function transformLines(
  text: string,
  start: number,
  end: number,
  transform: (lines: string[]) => string[]
): MarkdownFormatEdit {
  const block = lineBlock(text, start, end)
  const next = transform(block.lines).join('\n')
  return edit(block.start, block.end, next, block.start, block.start + next.length)
}

/** One past the item above at this indent, or 1 when no list at that level reaches the line. */
function nextNumber(above: readonly string[], indent: number): number {
  for (let at = above.length - 1; at >= 0; at--) {
    const line = above[at]
    const width = line.length - line.trimStart().length
    if (line.trim() === '' || width > indent) {
      continue
    }
    const item = width === indent ? NUMBERED_ITEM.exec(line) : null
    return item ? Number(item[1]) + 1 : 1
  }
  return 1
}

/** Numbers each nesting level on its own: a new deeper level starts at 1, a returning one goes on. */
function numberer(above: readonly string[]): (indent: number) => string {
  const levels: { indent: number; next: number }[] = []
  return (indent) => {
    while (levels.length > 0 && levels.at(-1)!.indent > indent) {
      levels.pop()
    }
    if (levels.at(-1)?.indent !== indent) {
      levels.push({ indent, next: levels.length > 0 ? 1 : nextNumber(above, indent) })
    }
    return `${levels.at(-1)!.next++}. `
  }
}

function toggleLinePrefix(
  command: LinePrefixCommand,
  lines: string[],
  above: readonly string[]
): string[] {
  const pattern = LINE_PREFIX[command]
  if (lines.every((line) => pattern.test(line))) {
    return lines.map((line) => line.replace(pattern, '$1'))
  }
  const number = numberer(above)
  return lines.map((line) => {
    const prefix = ANY_LINE_PREFIX.exec(line)
    const indent = prefix ? prefix[1] : /^\s*/.exec(line)![0]
    const rest = line.slice(prefix ? prefix[0].length : indent.length)
    const marker = command === 'numberedList' ? number(indent.length) : LINE_MARKERS[command]
    return `${indent}${marker}${rest}`
  })
}

/** Adds the list or quote marker to the selected lines, or removes it when all of them have it. */
export function linePrefixEdit(
  text: string,
  start: number,
  end: number,
  command: LinePrefixCommand
): MarkdownFormatEdit {
  const above = text
    .slice(0, lineBlock(text, start, end).start)
    .split('\n')
    .slice(0, -1)
  return transformLines(text, start, end, (lines) => toggleLinePrefix(command, lines, above))
}
