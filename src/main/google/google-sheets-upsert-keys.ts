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

/** Maps keys to the first stored row that holds them; -1 marks an input key still unmatched. */
export class UpsertRowIndex {
  private readonly byNumber = new Map<number, number>()
  private readonly byText = new Map<string, number>()

  get(key: UpsertKey): number | undefined {
    const byNumber = key.number === undefined ? undefined : this.byNumber.get(key.number)
    return byNumber ?? this.byText.get(key.text)
  }

  set(key: UpsertKey, row: number): void {
    if (key.number !== undefined) {
      this.byNumber.set(key.number, row)
    }
    this.byText.set(key.text, row)
  }
}

/**
 * Reject duplicate input keys, then index them so stored rows can be matched back to them.
 * Duplicates collide the way stored keys do: equal numbers, or equal text.
 */
export function createUpsertRowIndex(keys: readonly UpsertKey[], column: string): UpsertRowIndex {
  const index = new UpsertRowIndex()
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
    index.set(key, -1)
  }
  return index
}
