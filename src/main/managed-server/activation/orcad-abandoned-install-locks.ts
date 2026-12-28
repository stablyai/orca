/** Track confirmed-ended, pre-promotion POSIX install locks whose owner attempt failed to remove `.install-lock` over a dead transport. */

const MAX_ABANDONED_LOCKS = 64
const abandonedInstallLocks = new Set<string>()
let abandonedInstallLockRevision = 0

export function markAbandonedInstallLock(token: string): void {
  if (abandonedInstallLocks.size >= MAX_ABANDONED_LOCKS && !abandonedInstallLocks.has(token)) {
    const oldest = abandonedInstallLocks.values().next().value
    if (oldest !== undefined) {
      abandonedInstallLocks.delete(oldest)
    }
  }
  abandonedInstallLocks.add(token)
  abandonedInstallLockRevision += 1
}

export function forgetAbandonedInstallLock(token: string): void {
  abandonedInstallLocks.delete(token)
}

export function getAbandonedInstallLockRevision(): number {
  return abandonedInstallLockRevision
}

export function eligibleAbandonedInstallLockTokens(): string[] {
  return [...abandonedInstallLocks]
}
