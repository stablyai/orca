import { GoogleToolError } from './google-api-client'

/** Sheets `USER_ENTERED` strips one leading apostrophe (the force-text prefix) on write. */
export function normalizeUpsertInputKey(rawText: string): string {
  return (rawText.startsWith("'") ? rawText.slice(1) : rawText).trim()
}

export function createUpsertRowIndex(keys: readonly string[], column: string): Map<string, number> {
  const rows = new Map<string, number>()
  for (const key of keys) {
    if (!key) {
      throw new GoogleToolError(`A row has no value in the key column ${column}.`)
    }
    if (rows.has(key)) {
      throw new GoogleToolError(
        `Duplicate input key ${JSON.stringify(key)}. Keep one input row per key; nothing changed.`
      )
    }
    rows.set(key, -1)
  }
  return rows
}
