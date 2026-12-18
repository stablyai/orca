export type ProjectionFact = {
  value: unknown
  dependencies: readonly string[]
  owners: Set<string>
}

/** Open chat workers past the presentation window project settled dispatches absent from the candidate index, so their attention cannot be dependency-tracked. */
export function readDetachedFact<T>(
  facts: Map<string, ProjectionFact>,
  key: string,
  read: () => T
): T {
  const value = read()
  if (key.startsWith('attention:')) {
    facts.set(key, { value, dependencies: [], owners: new Set() })
  }
  return value
}
