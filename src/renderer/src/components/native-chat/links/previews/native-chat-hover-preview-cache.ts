type Entry<T> = {
  promise: Promise<T | null>
  settledAt: number | null
  value?: T
  /** When `value` was answered; a reread that fails or is under way keeps it. */
  answeredAt?: number
  bytes: number
  /** Started before an `expire`, so its answer may predate the change. */
  expired?: boolean
  retryable?: boolean
  accepts?: () => boolean
}

/** One request per key at a time; answers stay fresh for `freshMs`, and empty answers retry on the next open.
 * With `budget`, the oldest answers go once the cache holds more than `maxBytes`. */
export function createHoverPreviewCache<T>({
  freshMs,
  maxEntries,
  budget
}: {
  freshMs: number
  maxEntries: number
  budget?: { maxBytes: number; sizeOf: (value: T) => number }
}): {
  subscribe: (key: string, listener: () => void) => () => void
  read: (key: string) => T | null
  /** When `read`'s answer came in. */
  answeredAt: (key: string) => number | null
  load: (
    key: string,
    fetch: (expire: () => void) => Promise<T | null>,
    accepts?: () => boolean
  ) => Promise<T | null>
  /** The next load asks again, even past one already under way; `read` keeps the old answer. */
  expire: (key: string) => void
} {
  const entries = new Map<string, Entry<T>>()
  const listeners = new Map<string, Set<() => void>>()
  const notify = (key: string): void => {
    listeners.get(key)?.forEach((listener) => listener())
  }
  let totalBytes = 0
  const remove = (key: string): void => {
    totalBytes -= entries.get(key)?.bytes ?? 0
    entries.delete(key)
  }
  const evictOldest = (keep: string): void => {
    while (entries.size > maxEntries || (budget && totalBytes > budget.maxBytes)) {
      const oldest = entries.keys().next().value
      if (oldest === undefined || oldest === keep) {
        return
      }
      remove(oldest)
      notify(oldest)
    }
  }
  return {
    subscribe: (key, listener) => {
      const subscribers = listeners.get(key) ?? new Set()
      subscribers.add(listener)
      listeners.set(key, subscribers)
      return () => {
        // A repeat call, or one after the set was replaced, leaves the key's live set alone.
        if (
          subscribers.delete(listener) &&
          subscribers.size === 0 &&
          listeners.get(key) === subscribers
        ) {
          listeners.delete(key)
        }
      }
    },
    read: (key) => entries.get(key)?.value ?? null,
    answeredAt: (key) => entries.get(key)?.answeredAt ?? null,
    expire: (key) => {
      const entry = entries.get(key)
      if (entry?.settledAt != null) {
        entry.settledAt = 0
      } else if (entry) {
        entry.expired = true
      }
    },
    load: (key, fetch, accepts) => {
      const cached = entries.get(key)
      if (
        cached &&
        !cached.expired &&
        !cached.retryable &&
        (cached.settledAt !== null || cached.accepts?.() !== false) &&
        (cached.settledAt === null || Date.now() - cached.settledAt < freshMs)
      ) {
        return cached.promise
      }
      // A reread carries the last answer and its size, so `read` keeps painting it until a new
      // one arrives and the budget still counts it meanwhile.
      const entry: Entry<T> = {
        promise: Promise.resolve(null),
        settledAt: null,
        accepts,
        value: cached?.value,
        answeredAt: cached?.answeredAt,
        bytes: cached?.value === undefined ? 0 : cached.bytes
      }
      const forget = (): void => {
        if (entries.get(key) !== entry) {
          return
        }
        if (entry.value === undefined) {
          remove(key)
        } else {
          // A failed reread keeps the last answer, stale, so the next load asks again.
          entry.settledAt = 0
        }
      }
      entry.promise = fetch(() => {
        entry.retryable = true
      }).then(
        (value) => {
          if (accepts?.() === false) {
            forget()
            return null
          }
          if (!value) {
            forget()
            // A failed image refresh can keep the last title, but cannot extend its lifetime.
            if (
              cached?.retryable &&
              !cached.expired &&
              !entry.expired &&
              cached.settledAt !== null &&
              Date.now() - cached.settledAt < freshMs &&
              entries.get(key) === entry
            ) {
              entry.retryable = true
              entry.settledAt = cached.settledAt
              return entry.value ?? null
            }
          } else if (entries.get(key) === entry) {
            entry.settledAt = Date.now()
            entry.answeredAt = entry.settledAt
            entry.value = value
            totalBytes -= entry.bytes
            entry.bytes = budget?.sizeOf(value) ?? 0
            totalBytes += entry.bytes
            // Re-insert as newest so the budget evicts older answers, not this one.
            entries.delete(key)
            entries.set(key, entry)
            evictOldest(key)
            notify(key)
          }
          return value
        },
        (error: unknown) => {
          forget()
          throw error
        }
      )
      remove(key)
      entries.set(key, entry)
      totalBytes += entry.bytes
      evictOldest(key)
      return entry.promise
    }
  }
}
