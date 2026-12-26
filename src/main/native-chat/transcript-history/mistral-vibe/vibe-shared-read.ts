import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'

type Entry<T> = {
  controller: AbortController
  waiters: number
  settled?: { value: T; at: number }
  result: Promise<T>
}

/**
 * One read answers concurrent scans. Each caller waits on its own signal; the read has its own
 * lifetime and stops only when no caller is left waiting for it.
 */
export function createVibeSharedRead<T>(options: {
  read: (key: string, signal: AbortSignal) => Promise<{ value: T; cacheable: boolean }>
  isFresh: (key: string, value: T, at: number, signal?: AbortSignal) => boolean | Promise<boolean>
}) {
  const entries = new Map<string, Entry<T>>()
  const start = (key: string): Entry<T> => {
    const controller = new AbortController()
    // The handlers run after `entry` exists; the read itself never sees it.
    const result = options.read(key, controller.signal).then(
      ({ value, cacheable }) => {
        entry.settled = { value, at: Date.now() }
        // A fallback answers the scans already waiting, never a later one.
        if (!cacheable && entries.get(key) === entry) {
          entries.delete(key)
        }
        return value
      },
      (error: unknown) => {
        // A later read may have replaced this one: evict only our own entry.
        if (entries.get(key) === entry) {
          entries.delete(key)
        }
        throw error
      }
    )
    const entry: Entry<T> = { controller, waiters: 0, result }
    entry.result.catch(() => undefined)
    entries.set(key, entry)
    return entry
  }
  return {
    async get(key: string, signal?: AbortSignal): Promise<T> {
      signal?.throwIfAborted()
      let entry = entries.get(key)
      while (entry?.settled) {
        const { value, at } = entry.settled
        const fresh = await options.isFresh(key, value, at, signal)
        signal?.throwIfAborted()
        if (fresh) {
          return value
        }
        // Another caller may have replaced it during the check; a settled replacement is checked too.
        const current = entries.get(key)
        entry = current && current !== entry ? current : undefined
      }
      entry ??= start(key)
      entry.waiters++
      try {
        return await waitForPromiseWithSignal(entry.result, signal)
      } finally {
        if (--entry.waiters === 0 && !entry.settled) {
          entry.controller.abort()
          if (entries.get(key) === entry) {
            entries.delete(key)
          }
        }
      }
    },
    clear(): void {
      entries.clear()
    }
  }
}
