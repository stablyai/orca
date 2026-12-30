/** Counts numbered list items as Markdown does and as Docs will, where every new list starts at 1. */
export function createListNumbers() {
  // Each open list's last number and item; none for a bullet or a list that ended.
  let written: ({ number: number; delimiter?: string; content: number } | undefined)[] = []
  // The last number Docs shows at each level of the list being written.
  let docs: number[] = []
  return {
    /** A paragraph that is no numbered item: Docs starts a new list after it. */
    interrupt(): void {
      docs = []
    },
    /** A block at `column` ends every list whose last item's text starts further in. */
    endListsAt(column: number): void {
      written = written.map((list) => (list && column >= list.content ? list : undefined))
    },
    /** The next item's number, none for a bullet, and whether Docs can show the item as a list item.
     *  Its text starts at column `content`. */
    next(
      marker: string,
      level: number,
      content: number
    ): { number?: number; countedByDocs: boolean } {
      const typed = Number.parseInt(marker, 10)
      const delimiter = marker.at(-1)
      const previous = written[level]
      const number = Number.isNaN(typed)
        ? undefined
        : previous && previous.delimiter === delimiter
          ? previous.number + 1
          : typed
      written = written.slice(0, level)
      written[level] = number === undefined ? undefined : { number, delimiter, content }
      const shown = (docs[level] ?? 0) + 1
      docs = docs.slice(0, level)
      docs[level] = shown
      return { number, countedByDocs: number === undefined || number === shown }
    }
  }
}
