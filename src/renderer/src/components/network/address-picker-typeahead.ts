const TYPEAHEAD_RESET_MS = 700

type Typeahead = { query: string; updatedAt: number }

export const EMPTY_TYPEAHEAD: Typeahead = { query: '', updatedAt: 0 }

/** Adds a key to what was just typed, or starts over after a pause. */
export function extendTypeahead(previous: Typeahead, key: string, now: number): Typeahead {
  const query = now - previous.updatedAt > TYPEAHEAD_RESET_MS ? key : previous.query + key
  return { query, updatedAt: now }
}

/** The next row after the current one whose label starts with the query, wrapping around. */
export function findTypeaheadMatch<Item extends { command: string; label: string }>(
  items: readonly Item[],
  currentCommand: string,
  query: string
): Item | undefined {
  // Repeating one key steps through the rows that start with it.
  const repeatedKey = [...query].every((character) => character === query[0])
  const prefix = (repeatedKey ? query[0] : query).toLowerCase()
  const currentIndex = items.findIndex((item) => item.command === currentCommand)
  return [...items.slice(currentIndex + 1), ...items.slice(0, currentIndex + 1)].find((item) =>
    item.label.toLowerCase().startsWith(prefix)
  )
}
