/** Members of persistent pools whose pod was deleted while its volume is kept for reuse, by pool:
 *  away (never live, never placed) until a pod comes back on that volume. */
const parkedByPool = new Map<string, ReadonlySet<string>>()

export function noteParkedPods(pool: string, environmentIds: readonly string[]): void {
  if (environmentIds.length) {
    parkedByPool.set(pool, new Set(environmentIds))
  } else {
    parkedByPool.delete(pool)
  }
}

export function parkedPoolPods(): ReadonlySet<string> {
  return new Set([...parkedByPool.values()].flatMap((ids) => [...ids]))
}

/** A retired host is parked nowhere (it would be written away again). */
export function forgetParkedPod(environmentId: string): void {
  for (const [pool, ids] of parkedByPool) {
    if (ids.has(environmentId)) {
      noteParkedPods(
        pool,
        [...ids].filter((id) => id !== environmentId)
      )
    }
  }
}
