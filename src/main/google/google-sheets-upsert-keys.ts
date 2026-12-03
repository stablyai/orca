import { GoogleToolError } from './google-api-client'

/** Validate every normalized key before an upsert can send updates or append rows. */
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
