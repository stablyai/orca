/** Counts numbered list items as Markdown does and as Docs will, where every new list starts at 1. */
export function createListNumbers() {
  // Each open list's last item, without a number for a bullet; none for a list that ended.
  let written: ({ number?: number; contentColumn: number } | undefined)[] = []
  // The last number Docs shows at each level of the list being written.
  let docs: number[] = []
  return {
    /** A paragraph that is no numbered item: Docs starts a new list after it. */
    interrupt(): void {
      docs = []
    },
    /** A block at `column` ends every list whose last item's text it isn't indented under. */
    endListsAt(column: number): void {
      written = written.map((item) => (item && column >= item.contentColumn ? item : undefined))
    },
    /** The next item's number, none for a bullet, and whether Docs can show the item as a list item. */
    next(
      marker: string,
      level: number,
      contentColumn: number
    ): { number?: number; countedByDocs: boolean } {
      const typed = Number.parseInt(marker, 10)
      const previous = written[level]?.number
      const number = Number.isNaN(typed) ? undefined : previous === undefined ? typed : previous + 1
      written = written.slice(0, level)
      written[level] = { number, contentColumn }
      const shown = (docs[level] ?? 0) + 1
      docs = docs.slice(0, level)
      docs[level] = shown
      return { number, countedByDocs: number === undefined || number === shown }
    }
  }
}
