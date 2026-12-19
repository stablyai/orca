const repoBusyHolds = new Map<string, Set<symbol>>()

/** Defer maintenance during a scoped fetch without replacing the regular probe or arming a target. */
export function holdRepoRefMaintenance(key: string): () => void {
  const holds = repoBusyHolds.get(key) ?? new Set<symbol>()
  const hold = Symbol()
  holds.add(hold)
  repoBusyHolds.set(key, holds)
  return () => {
    if (holds.delete(hold) && holds.size === 0) {
      repoBusyHolds.delete(key)
    }
  }
}

export function hasRepoRefMaintenanceHold(key: string): boolean {
  return repoBusyHolds.has(key)
}
