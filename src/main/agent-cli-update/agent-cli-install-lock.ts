import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'

const installLocks = new Map<string, { slots: PrioritySemaphore; users: number }>()
export const blockedInstalls = new Set<string>()

/** A version probe and a mutation of the same installation must observe separate snapshots. */
export async function withCliInstall<T>(
  key: string,
  mode: 'read' | 'write',
  work: () => Promise<T>
): Promise<T> {
  let lock = installLocks.get(key)
  if (!lock) {
    lock = { slots: new PrioritySemaphore(1), users: 0 }
    installLocks.set(key, lock)
  }
  lock.users++
  const unlock = await lock.slots.acquire(mode === 'write' ? 0 : 1)
  try {
    return await work()
  } finally {
    unlock()
    if (--lock.users === 0) {
      installLocks.delete(key)
    }
  }
}
