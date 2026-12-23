// Admit pages before they retain a response body. Sixteen 1 MiB pages fit the parser queue.
export const withPageFetchSlot = createFetchSlots(16, 64)
export const withImageFetchSlot = createFetchSlots(6)

function createFetchSlots(limit: number, maxWaiting?: number) {
  let active = 0
  const waiting = new Set<() => void>()
  return async function withSlot<T>(
    signal: AbortSignal,
    fetch: () => Promise<T>,
    onOverflow?: () => void
  ): Promise<T | null> {
    if (signal.aborted) {
      return null
    }
    if (active < limit) {
      active += 1
    } else {
      if (maxWaiting !== undefined && waiting.size >= maxWaiting) {
        onOverflow?.()
        return null
      }
      const granted = await new Promise<boolean>((resolve) => {
        const wake = (): void => {
          waiting.delete(wake)
          signal.removeEventListener('abort', abort)
          resolve(true)
        }
        const abort = (): void => {
          waiting.delete(wake)
          resolve(false)
        }
        waiting.add(wake)
        signal.addEventListener('abort', abort, { once: true })
      })
      if (!granted) {
        return null
      }
    }
    try {
      return await fetch()
    } finally {
      // Hand the counted slot directly to the oldest waiter.
      const next = waiting.values().next().value
      if (next) {
        next()
      } else {
        active--
      }
    }
  }
}
