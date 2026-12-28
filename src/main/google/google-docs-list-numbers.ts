/** Counts numbered list items as Markdown does and as Docs will, where every new list starts at 1. */
export function createListNumbers() {
  // Each open list's last number; none for a bullet or a list that ended.
  let written: (number | undefined)[] = []
  // The last number Docs shows at each level of the list being written.
  let docs: number[] = []
  return {
    /** A paragraph that is no numbered item: Docs starts a new list after it. */
    interrupt(): void {
      docs = []
    },
    /** A block at `column` ends every list whose items, at `listColumns`, it isn't indented under. */
    endListsAt(column: number, listColumns: readonly number[]): void {
      // Text after `1. ` starts three columns in.
      written = listColumns.map((at, level) => (column >= at + 3 ? written[level] : undefined))
    },
    /** The next item's number, none for a bullet, and whether Docs can show the item as a list item. */
    next(marker: string, level: number): { number?: number; countedByDocs: boolean } {
      const typed = Number.parseInt(marker, 10)
      const previous = written[level]
      const number = Number.isNaN(typed) ? undefined : previous === undefined ? typed : previous + 1
      written = written.slice(0, level)
      written[level] = number
      const shown = (docs[level] ?? 0) + 1
      docs = docs.slice(0, level)
      docs[level] = shown
      return { number, countedByDocs: number === undefined || number === shown }
    }
  }
}
