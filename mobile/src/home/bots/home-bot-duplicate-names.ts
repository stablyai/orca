import type { HomeBotRow } from './home-bot-row-views'

export function normalizeHomeBotTitle(title: string): string {
  return title.trim().toLowerCase()
}

/** More than one computer's rows: stops at the second computer it meets. */
export function spansComputers(rows: readonly HomeBotRow[]): boolean {
  const first = rows[0]?.placeKey
  return rows.some((row) => row.placeKey !== first)
}

/** Normalized titles that appear on more than one computer (`placeKey`). */
export function duplicateHomeBotTitles(rows: readonly HomeBotRow[]): ReadonlySet<string> | null {
  if (rows.length < 2 || !spansComputers(rows)) {
    return null
  }
  const placeOf = new Map<string, string | null>()
  let duplicates: Set<string> | null = null
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!
    const key = normalizeHomeBotTitle(row.title)
    const place = placeOf.get(key)
    if (place === undefined) {
      placeOf.set(key, row.placeKey)
    } else if (place !== null && place !== row.placeKey) {
      placeOf.set(key, null)
      duplicates ??= new Set()
      duplicates.add(key)
    }
  }
  return duplicates
}

/** Keys of rows whose title another computer's row also has. */
export function sameNameKeys(rows: readonly HomeBotRow[]): Set<string> {
  const duplicates = duplicateHomeBotTitles(rows)
  if (!duplicates) {
    return new Set()
  }
  const keys = new Set<string>()
  for (const row of rows) {
    if (duplicates.has(normalizeHomeBotTitle(row.title))) {
      keys.add(row.key)
    }
  }
  return keys
}
