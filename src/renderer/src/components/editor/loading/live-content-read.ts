// Reuse live reads across visibility changes; invalidation generations distinguish superseded reads.
export function hasLiveRead(
  generationsById: Record<string, number>,
  outstandingById: Record<string, number>,
  id: string
): boolean {
  const generation = generationsById[id]
  return generation !== undefined && outstandingById[id] === generation
}
