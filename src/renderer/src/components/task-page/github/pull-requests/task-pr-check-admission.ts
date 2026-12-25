import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// Reserve capacity per host for the next list and count across Tasks instances and remounts.
const checkReadSlots = new Map<string, PrioritySemaphore>()

export async function readTaskPRChecks<T>(
  target: RuntimeClientTarget,
  signal: AbortSignal | undefined,
  read: () => Promise<T>
): Promise<T> {
  const key = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
  let slots = checkReadSlots.get(key)
  if (!slots) {
    slots = new PrioritySemaphore(2)
    checkReadSlots.set(key, slots)
  }
  const release = await slots.acquire(0, signal)
  try {
    return await read()
  } finally {
    release()
  }
}
