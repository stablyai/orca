import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'

// Reserve capacity for the next list and count across Tasks instances and remounts.
const checkReadSlots = new PrioritySemaphore(2)

export async function readTaskPRChecks<T>(
  signal: AbortSignal | undefined,
  read: () => Promise<T>
): Promise<T> {
  const release = await checkReadSlots.acquire(0, signal)
  try {
    return await read()
  } finally {
    release()
  }
}
