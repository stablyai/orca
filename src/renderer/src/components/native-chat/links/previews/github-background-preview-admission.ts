import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'

const backgroundSlots = new PrioritySemaphore(2)
const MAX_RETRY_MS = 15 * 60_000

export type BackgroundPreviewRefresh<T> = {
  freshMs: number
  load: () => Promise<T | null>
  /** The last good answer and when this renderer read it. */
  read: () => { value: T; fetchedAt: number } | null
  /** An answer that can no longer change, so polling stops. */
  settled: (value: T) => boolean
}

const refreshes = new Map<string, { users: number; stop: () => void }>()

/** Keeps one cached preview fresh while anything shows it: one loop and at most one permit per key,
 *  two keys at a time. Hover and retry bypass this queue. */
export function retainBackgroundPreviewRefresh<T>(
  key: string,
  refresh: BackgroundPreviewRefresh<T>
): () => void {
  let entry = refreshes.get(key)
  if (!entry) {
    entry = { users: 0, stop: startRefresh(refresh) }
    refreshes.set(key, entry)
  }
  entry.users++
  const held = entry
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    if (--held.users === 0 && refreshes.get(key) === held) {
      refreshes.delete(key)
      held.stop()
    }
  }
}

function startRefresh<T>({
  freshMs,
  load,
  read,
  settled
}: BackgroundPreviewRefresh<T>): () => void {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false
  let failures = 0
  // A failure's backoff outlives visibility changes, so returning to the window can't skip it.
  let retryAt = 0
  const tick = async (): Promise<void> => {
    clearTimeout(timer)
    const cached = read()
    if (pending || controller.signal.aborted || (cached && settled(cached.value))) {
      return
    }
    if (document.visibilityState !== 'visible') {
      return
    }
    const due = Math.max(retryAt, cached ? cached.fetchedAt + freshMs : 0)
    if (due > Date.now()) {
      timer = setTimeout(() => void tick(), due - Date.now())
      return
    }
    pending = true
    let item: T | null = null
    let asked = false
    try {
      const release = await backgroundSlots.acquire(0, controller.signal)
      try {
        // A window hidden while this waited for a permit asks once it shows again.
        asked = !controller.signal.aborted && document.visibilityState === 'visible'
        item = asked ? await load() : null
      } finally {
        release()
      }
    } catch {
      item = null
    }
    pending = false
    if (controller.signal.aborted || !asked) {
      return
    }
    if (item) {
      failures = 0
      // An answer the cache declined has no new fetchedAt, so wait a full interval either way.
      retryAt = Date.now() + freshMs
    } else {
      failures++
      retryAt = Date.now() + Math.min(freshMs * 2 ** failures, MAX_RETRY_MS)
    }
    void tick()
  }
  const resume = (): void => void tick()
  document.addEventListener('visibilitychange', resume)
  void tick()
  return () => {
    controller.abort()
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', resume)
  }
}
