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
