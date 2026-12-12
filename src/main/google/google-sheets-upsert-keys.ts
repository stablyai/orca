import { GoogleToolError } from './google-api-client'

/** One upsert key as it will read back: `signature` compares, `label` is what a message shows. */
export type UpsertKey = { signature: string; label: string }

export function requireUniqueUpsertKeys(keys: readonly UpsertKey[], column: string): void {
  const seen = new Set<string>()
  for (const key of keys) {
    if (!key.label) {
      throw new GoogleToolError(`A row has no value in the key column ${column}.`)
    }
    if (seen.has(key.signature)) {
      throw new GoogleToolError(
        `Duplicate input key ${JSON.stringify(key.label)}. Keep one input row per key; nothing changed.`
      )
    }
    seen.add(key.signature)
  }
}
