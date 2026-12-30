export type ListMotion = {
  /** Stands beside the rows, which is how they are found. */
  mark: (node: unknown) => void
  /** Notes where every row is drawn, for `play` after the change. */
  read: () => void
  play: () => void
  stop: () => void
}

// Only the page moves rows; the app's own lists keep the platform's instant change.
export const createListMotion = (_inline: boolean): ListMotion | null => null
