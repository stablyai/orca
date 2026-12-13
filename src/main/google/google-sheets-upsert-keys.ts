import { GoogleToolError } from './google-api-client'

/** Sheets `USER_ENTERED` strips one leading apostrophe (the force-text prefix) on write. */
export function normalizeUpsertInputKey(rawText: string): string {
  return (rawText.startsWith("'") ? rawText.slice(1) : rawText).trim()
}

/** One upsert key as it will read back: a number when it stores as one, its exact text always. */
export type UpsertKey = { number?: number; text: string; label: string }

/** Two keys collide when they store the same number, or spell the same text. */
export function sameUpsertKey(a: UpsertKey, b: UpsertKey): boolean {
  return (
    (a.number !== undefined && b.number !== undefined && a.number === b.number) || a.text === b.text
  )
}

export function requireUniqueUpsertKeys(keys: readonly UpsertKey[], column: string): void {
  const numbers = new Set<number>()
  const texts = new Set<string>()
  for (const key of keys) {
    if (!key.label) {
      throw new GoogleToolError(`A row has no value in the key column ${column}.`)
    }
    const duplicates = (key.number !== undefined && numbers.has(key.number)) || texts.has(key.text)
    if (duplicates) {
      throw new GoogleToolError(
        `Duplicate input key ${JSON.stringify(key.label)}. Keep one input row per key; nothing changed.`
      )
    }
    if (key.number !== undefined) {
      numbers.add(key.number)
    }
    texts.add(key.text)
  }
}
