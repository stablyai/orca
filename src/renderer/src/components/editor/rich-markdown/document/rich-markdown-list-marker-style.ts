import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'

const LIST_ITEM = /^((?:[ \t]*>)*[ \t]*)(?:([-+*])|(\d{1,9})([.)]))(?:[ \t]|$)/
const QUOTE_PREFIX = /^(?:[ \t]*>)*[ \t]*/
export const THEMATIC_BREAK = /^[> \t]*([-*])[ \t]*(?:\1[ \t]*){2,}$/

type ListItemLine = { line: number; prefix: string; delimiter: string }
type OpenList = { indent: number; contentIndent: number; ordered: boolean; items: ListItemLine[] }

/** A round trip can trim a single typed space from an item without changing its list. */
export function onlyDropsTrailingListItemSpaces(edited: string, reopened: string): boolean {
  if (reopened.length >= edited.length || !/\S $/m.test(edited)) {
    return false
  }
  const lines = edited.split('\n')
  const reopenedLines = reopened.split('\n')
  if (lines.length !== reopenedLines.length) {
    return false
  }
  const fences = createMarkdownFenceTracker()
  let fencePrefix = ''
  return lines.every((line, index) => {
    const unchanged = line === reopenedLines[index]
    const prefix = QUOTE_PREFIX.exec(line)![0]
    if (fences.insideFence) {
      // The serializer closes at the opening's indentation and quote depth.
      if (prefix === fencePrefix) {
        fences.consumeRange(line, prefix.length, line.length)
      }
      return unchanged
    }
    const marker = LIST_ITEM.exec(line)
    const contentStart = marker?.[0].length ?? prefix.length
    if (fences.consumeRange(line, contentStart, line.length)) {
      fencePrefix = marker ? marker[1].padEnd(contentStart) : prefix
      return unchanged
    }
    if (unchanged) {
      return true
    }
    return (
      marker !== null &&
      !THEMATIC_BREAK.test(line) &&
      /\S $/.test(line.slice(contentStart)) &&
      line.slice(0, -1) === reopenedLines[index]
    )
  })
}

function findMixedMarkerLists(lines: readonly string[]): ListItemLine[][] {
  const lists: OpenList[] = []
  let open: OpenList[] = []
  const fences = createMarkdownFenceTracker()
  let afterBlankLine = false
  for (const [line, text] of lines.entries()) {
    const content = text.replace(QUOTE_PREFIX, '')
    if (fences.consume(content) || fences.insideFence) {
      continue
    }
    if (!content) {
      afterBlankLine = true
      continue
    }
    const match = THEMATIC_BREAK.test(text) ? null : LIST_ITEM.exec(text)
    const indent = match ? match[1].length : text.length - content.length
    if (!match) {
      if (afterBlankLine) {
        open = open.filter((list) => list.contentIndent <= indent)
      }
      afterBlankLine = false
      continue
    }
    afterBlankLine = false
    const [, , bullet, number = '', orderedDelimiter] = match
    const ordered = !bullet
    open = open.filter((list) => list.indent <= indent)
    let list = open.at(-1)
    if (!list || indent >= list.contentIndent || list.ordered !== ordered) {
      if (list && indent < list.contentIndent) {
        open.pop()
      }
      list = { indent, contentIndent: indent, ordered, items: [] }
      open.push(list)
      lists.push(list)
    }
    list.contentIndent = indent + number.length + 2
    list.items.push({
      line,
      prefix: match[1] + number,
      delimiter: bullet ?? orderedDelimiter
    })
  }
  return lists
    .map((list) => list.items)
    .filter((items) => items.some((item) => item.delimiter !== items[0].delimiter))
}

/** The serializer writes `-` and `1.`; a new item among `*` or `1)` items would start another list. */
export function matchInsertedListMarkers(
  merged: string,
  source: string,
  keepEdited = true
): string {
  const lines = merged.split('\n')
  const sourceText = source.split('\n')
  const sourceLines = new Set(sourceText)
  // With no line added or removed, an item that still has its marker was edited, not inserted.
  const isEditInPlace = keepEdited && lines.length === sourceText.length
  for (const items of findMixedMarkerLists(lines)) {
    const isKept = ({ line, prefix, delimiter }: ListItemLine): boolean =>
      sourceLines.has(lines[line]) ||
      (isEditInPlace && sourceText[line].startsWith(prefix + delimiter))
    let own = (items.find(isKept) ?? items[0]).delimiter
    for (const item of items) {
      if (isKept(item)) {
        own = item.delimiter
      } else {
        const { line, prefix } = item
        lines[line] = `${prefix}${own}${lines[line].slice(prefix.length + 1)}`
      }
    }
  }
  return lines.join('\n')
}
