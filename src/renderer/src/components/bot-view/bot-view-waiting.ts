// Which ask the Bots page's panel moves to once one is answered: the one after it in the page's
// Waiting order, wrapping around. An answered ask often leaves the order before the move happens, so
// its last known place stands in for it, and the ask that slid into that place comes next.
export function nextWaitingAfter<T extends { key: string }>(
  waiting: readonly T[],
  answeredKey: string,
  lastIndex: number
): T | null {
  const index = waiting.findIndex((entry) => entry.key === answeredKey)
  // Still listed: start right after it. Gone: the entry now at its old place followed it.
  const start = index === -1 ? Math.min(Math.max(lastIndex, 0), waiting.length) : index + 1
  const ordered = [...waiting.slice(start), ...waiting.slice(0, start)]
  return ordered.find((entry) => entry.key !== answeredKey) ?? null
}
