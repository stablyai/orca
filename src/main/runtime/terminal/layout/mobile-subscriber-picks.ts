// Most-recent mobile actor owns phone-fit dimensions.
export function pickMostRecentActor(
  inner: Map<string, { clientId: string; lastActedAt: number }>
): { clientId: string; lastActedAt: number } | null {
  let best: { clientId: string; lastActedAt: number } | null = null
  for (const sub of inner.values()) {
    if (best === null || sub.lastActedAt > best.lastActedAt) {
      best = sub
    }
  }
  return best
}

// Restore from the earliest subscriber with a non-null baseline; passive desktop joins captured none.
export function pickEarliestRestoreTarget(
  inner: Map<
    string,
    { subscribedAt: number; previousCols: number | null; previousRows: number | null }
  >
): { previousCols: number; previousRows: number } | null {
  let best: { subscribedAt: number; previousCols: number; previousRows: number } | null = null
  for (const sub of inner.values()) {
    if (sub.previousCols == null || sub.previousRows == null) {
      continue
    }
    if (best === null || sub.subscribedAt < best.subscribedAt) {
      best = {
        subscribedAt: sub.subscribedAt,
        previousCols: sub.previousCols,
        previousRows: sub.previousRows
      }
    }
  }
  return best ? { previousCols: best.previousCols, previousRows: best.previousRows } : null
}
