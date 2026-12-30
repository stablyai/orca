/** The rows a list has mounted, by key. */
export type ListRows = Map<string, unknown>

// Only the page slides rows; the app's own lists keep the platform's instant change.
export function readRowTops(_rows: ListRows): ReadonlyMap<string, number> | null {
  return null
}

export function slideRows(_rows: ListRows, _before: ReadonlyMap<string, number>): void {}
