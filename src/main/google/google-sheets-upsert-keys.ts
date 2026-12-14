import { GoogleToolError } from './google-api-client'

/** Sheets `USER_ENTERED` strips one leading apostrophe (the force-text prefix) on write. */
export function normalizeUpsertInputKey(rawText: string): string {
  return (rawText.startsWith("'") ? rawText.slice(1) : rawText).trim()
}

export function requireUniqueUpsertKeys(keys: readonly string[], column: string): void {
  const seen = new Set<string>()
  for (const key of keys) {
    if (!key) {
      throw new GoogleToolError(`A row has no value in the key column ${column}.`)
    }
    if (seen.has(key)) {
      throw new GoogleToolError(
        `Duplicate input key ${JSON.stringify(key)}. Keep one input row per key; nothing changed.`
      )
    }
    seen.add(key)
  }
}

export function requireUnambiguousStoredKeys(
  keys: readonly string[],
  rows: readonly string[][],
  keyColumn: number,
  firstRow: number
): void {
  const wanted = new Set(keys)
  const firstMatch = new Map<string, number>()
  for (let index = 1; index < rows.length; index++) {
    const key = rows[index]?.[keyColumn]
    if (key === undefined || !wanted.has(key)) {
      continue
    }
    const row = firstRow + index
    const previous = firstMatch.get(key)
    if (previous !== undefined) {
      throw new GoogleToolError(
        `Existing key ${JSON.stringify(key)} matches rows ${previous}, ${row}. Make that key unique in the sheet; nothing changed.`
      )
    }
    firstMatch.set(key, row)
  }
}
