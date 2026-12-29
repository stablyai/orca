import { cutColumns } from '../lists/rich-markdown-ordered-item-dedent'
import { expandColumns, listThematicBreak } from '../lists/rich-markdown-ordered-list-lines'

const LIST_MARKER = /([-+*]|\d+[.)])([ \t]+|$)/y
const NUMBER_ABOVE_ONE = /^(?!1[.)])\d/

/** Reads lines in order; returns the content column of the list item an HTML line is in, or 0. */
export function createListContentColumnReader(): (line: string) => number {
  const columns: number[] = []
  let isAfterBlank = true

  return (line) => {
    const { width: indent, rest: text } = cutColumns(line)
    if (text.trim() === '') {
      isAfterBlank = true
      return 0
    }
    // Directly under text, only a list that starts at 1 is a list.
    const isText =
      listThematicBreak.test(text) ||
      (!isAfterBlank && columns.length === 0 && NUMBER_ABOVE_ONE.test(text))
    LIST_MARKER.lastIndex = 0
    let marker = isText ? null : LIST_MARKER.exec(text)
    // A shallower line of text directly below an item still continues its paragraph.
    if (marker || isAfterBlank || text.startsWith('<')) {
      while ((columns.at(-1) ?? 0) > indent) {
        columns.pop()
      }
    }
    isAfterBlank = false
    let column = indent
    // Four columns in, a marker is code and starts no item.
    while (marker && column - (columns.at(-1) ?? 0) < 4) {
      const markerEnd = column + marker[1].length
      const contentStart = expandColumns(marker[2], markerEnd)
      const startsWithCode = contentStart - markerEnd > 4
      column = startsWithCode || !marker[2] ? markerEnd + 1 : contentStart
      columns.push(column)
      marker = startsWithCode ? null : LIST_MARKER.exec(text)
    }
    return columns.at(-1) ?? 0
  }
}
