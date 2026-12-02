// Reading JSON the L12 scripts didn't produce (gh, sqlite3, orca --json, a host's reply) without
// casts: anything that isn't the expected shape reads as empty, and callers check the fields they use.

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The value as a plain object, or an empty one. */
export function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/** The value's plain-object entries, or none. */
export function rowsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}
