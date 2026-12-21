/**
 * Runtime-local activity bridge used by lifecycle and the Persistant work store.
 * A work is active until it reaches a terminal state or explicitly releases its lease.
 * The count is deliberately process-local. Durable work recovery reacquires leases on boot.
 */
const active = new Set<string>()

export function acquirePersistentWorkLease(workId: string): () => void {
  if (!workId) {
    throw new Error('Persistent work lease requires a work id')
  }
  active.add(workId)
  let released = false
  return () => {
    if (!released) {
      released = true
      active.delete(workId)
    }
  }
}

export function persistentWorkBusy(): boolean {
  return active.size > 0
}

export function persistentWorkLeaseCount(): number {
  return active.size
}

export function resetPersistentWorkActivityForTests(): void {
  active.clear()
}
