import {
  columns,
  leadingSpace
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'

const NUMBERED_ITEM = /^[ \t]*(\d{1,9})[.)][ \t]/
const NEST_MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/
const MAX_ITEM_NUMBER = 999_999_999

/** One past the item above at this indent, or 1 when no list at that level reaches the line. */
function nextNumber(
  above: readonly string[],
  indent: number,
  isItem: (line: number) => boolean
): number {
  for (let at = above.length - 1; at >= 0; at--) {
    const line = above[at]
    const width = columns(leadingSpace(line))
    if (line.trim() === '' || width > indent) {
      continue
    }
    // A number the parser reads as paragraph text continues no list.
    const item = width === indent && isItem(at) ? NUMBERED_ITEM.exec(line) : null
    // Past the largest marker, a valid `1.` goes on with the list as well.
    return item && Number(item[1]) < MAX_ITEM_NUMBER ? Number(item[1]) + 1 : 1
  }
  return 1
}

/** Numbers each nesting level on its own: a new deeper level starts at 1, a returning one goes on. */
export function numberer(
  above: readonly string[],
  isItem: (line: number) => boolean
): (indent: number) => string {
  const levels: { indent: number; next: number }[] = []
  return (indent) => {
    while (levels.length > 0 && levels.at(-1)!.indent > indent) {
      levels.pop()
    }
    if (levels.at(-1)?.indent !== indent) {
      levels.push({ indent, next: levels.length > 0 ? 1 : nextNumber(above, indent, isItem) })
    }
    const level = levels.at(-1)!
    level.next = level.next > MAX_ITEM_NUMBER ? 1 : level.next
    return `${level.next++}. `
  }
}

type Level = { indent: number; content: number | null; movedContent: number }

/** Moves each nested line with the item above it, so a wider or narrower marker keeps the nesting. */
export function nester() {
  const levels: Level[] = []
  return {
    top: (): number | undefined => levels[0]?.indent,
    indent(from: number): number {
      while (levels.length > 0 && levels.at(-1)!.indent >= from) {
        levels.pop()
      }
      const parent = levels.at(-1)
      if (!parent) {
        return from
      }
      const shift = parent.content === null ? 0 : parent.movedContent - parent.content
      return Math.max(parent.movedContent, from + shift)
    },
    /** The line at `from` columns moved to `to`, as `indent` gave it: past the text column of the
     *  item that holds it, what the line indents by is its own, such as a code line's tab. */
    move(line: string, from: number, to: number): string {
      if (to === from) {
        return line
      }
      const content = levels.at(-1)?.content
      const boundary = content == null ? from : Math.min(from, content)
      return reindented(line, boundary, to - from + boundary)
    },
    push(level: Level): void {
      levels.push(level)
    }
  }
}

/** The line with its indent up to column `boundary` made `to` spaces. Past that column the line
 *  keeps its whitespace as written, so a code line's tab stays a tab; a tab across the boundary
 *  gives the columns past it as spaces, as Markdown reads them. */
export function reindented(line: string, boundary: number, to: number): string {
  const space = leadingSpace(line)
  let length = 0
  while (length < space.length && columns(space.slice(0, length)) < boundary) {
    length++
  }
  const over = Math.max(0, columns(space.slice(0, length)) - boundary)
  return `${' '.repeat(Math.max(0, to + over))}${line.slice(length)}`
}

/** The column the text of the line's list marker starts at, or null without one. */
export function contentColumn(line: string): number | null {
  const space = leadingSpace(line)
  const marker = NEST_MARKER.exec(line.slice(space.length))
  return marker ? columns(space + marker[0]) : null
}
