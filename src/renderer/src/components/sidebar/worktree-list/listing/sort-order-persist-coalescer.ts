export const SORT_ORDER_PERSIST_DEBOUNCE_MS = 500
export const SORT_ORDER_PERSIST_MAX_WAIT_MS = 2_000

export type SortOrderPersistCoalescer = {
  schedule: (ids: readonly string[]) => void
  flush: () => void
  cancel: () => void
}

/** Coalesce bursty automatic smart-sort writes with a trailing debounce and a bounded max-wait. */
export function createSortOrderPersistCoalescer(
  persist: (ids: readonly string[]) => void,
  options: { debounceMs?: number; maxWaitMs?: number } = {}
): SortOrderPersistCoalescer {
  const debounceMs = options.debounceMs ?? SORT_ORDER_PERSIST_DEBOUNCE_MS
  const maxWaitMs = options.maxWaitMs ?? SORT_ORDER_PERSIST_MAX_WAIT_MS
  let pendingIds: readonly string[] | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer)
      maxWaitTimer = null
    }
  }

  const flush = (): void => {
    clearTimers()
    const latestIds = pendingIds
    pendingIds = null
    if (latestIds && latestIds.length > 0) {
      persist(latestIds)
    }
  }

  const cancel = (): void => {
    clearTimers()
    pendingIds = null
  }

  const schedule = (ids: readonly string[]): void => {
    if (ids.length === 0) {
      cancel()
      return
    }
    pendingIds = ids
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(flush, debounceMs)
    if (maxWaitTimer === null) {
      maxWaitTimer = setTimeout(flush, maxWaitMs)
    }
  }

  return { schedule, flush, cancel }
}
