import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'

const backgroundSlots = new PrioritySemaphore(2)

/** Hover and retry bypass the background queue. */
export async function loadBackgroundGitHubPreview<T>(
  load: () => Promise<T | null>,
  signal: AbortSignal
): Promise<T | null> {
  const release = await backgroundSlots.acquire(0, signal)
  try {
    return signal.aborted ? null : await load()
  } finally {
    release()
  }
}
