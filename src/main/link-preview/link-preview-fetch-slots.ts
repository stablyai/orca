import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'

// Admit pages before they retain a response body. Sixteen 1 MiB pages fit the parser queue.
const slots = new PrioritySemaphore(16)

export async function withPageFetchSlot<T>(
  signal: AbortSignal,
  fetch: () => Promise<T>
): Promise<T | null> {
  if (signal.aborted || slots.pendingCount >= 64) {
    return null
  }
  const release = await slots.acquire(0, signal).catch(() => null)
  try {
    return !release || signal.aborted ? null : await fetch()
  } finally {
    release?.()
  }
}
