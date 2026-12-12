import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'

// A page read hauls the accessibility tree through the UI thread. Reads from many pages stacked
// into stalls of hundreds of ms, and back to back they kept Orca's window busy most of the time (#60396).

/** A read that hit its cap hauled no tree, so other pages do not rest that long after it. */
const MAX_REST_MS = 1_000
/** A wedged page's read gives the lane up, so healthy pages do not wait out its cap. */
const MAX_HOLD_MS = 2_000
/** Behind a deep queue a read starts anyway, so its command is held no longer than a read's own cap again. */
const MAX_WAIT_MS = 5_000

const lane = new PrioritySemaphore(1)
let lastRead: { browserPageId: string; restUntil: number } | null = null

/** Runs page reads one at a time across all pages; another page's read first rests as long as the last one took. */
export async function runPageRead<T>(browserPageId: string, read: () => Promise<T>): Promise<T> {
  const arrivedAt = performance.now()
  const release = await lane.acquire(0, AbortSignal.timeout(MAX_WAIT_MS)).catch(() => null)
  if (!release) {
    return read()
  }
  const hold = setTimeout(release, MAX_HOLD_MS)
  // A page's own reads follow each other as before, so a lone agent never waits on itself.
  if (lastRead && lastRead.browserPageId !== browserPageId) {
    // Resting counts toward the wait bound.
    const rest = Math.min(lastRead.restUntil, arrivedAt + MAX_WAIT_MS) - performance.now()
    if (rest > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, rest)
      })
    }
  }
  const startedAt = performance.now()
  try {
    return await read()
  } finally {
    const endedAt = performance.now()
    lastRead = { browserPageId, restUntil: endedAt + Math.min(endedAt - startedAt, MAX_REST_MS) }
    clearTimeout(hold)
    release()
  }
}
