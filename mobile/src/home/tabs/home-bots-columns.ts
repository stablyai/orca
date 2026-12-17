import { layout, spacing } from '../../theme/mobile-theme'

// About a phone row's width: narrower and a bot's title and its trailing count crowd each other.
const MIN_COLUMN_WIDTH = 340
const MAX_COLUMNS = 3
export const HOME_BOTS_COLUMN_GAP = spacing.lg

/** How many side-by-side cards of bots fit a wide window. */
export function homeBotsColumnCount(windowWidth: number): number {
  const available = windowWidth - 2 * layout.screenInset
  const fit = Math.floor(
    (available + HOME_BOTS_COLUMN_GAP) / (MIN_COLUMN_WIDTH + HOME_BOTS_COLUMN_GAP)
  )
  return Math.min(MAX_COLUMNS, Math.max(1, fit))
}

/** The rows down each column in list order, the first columns one longer; always `columns` tracks, some empty. */
export function splitIntoColumns<T>(rows: readonly T[], columns: number): T[][] {
  const base = Math.floor(rows.length / columns)
  const longer = rows.length % columns
  const tracks: T[][] = []
  let start = 0
  for (let index = 0; index < columns; index++) {
    const end = start + base + (index < longer ? 1 : 0)
    tracks.push(rows.slice(start, end))
    start = end
  }
  return tracks
}
