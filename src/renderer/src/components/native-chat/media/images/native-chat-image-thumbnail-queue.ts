const MAX_CONCURRENT_DECODES = 2
const queuedDecodeSlots = new Set<() => void>()
let activeDecodes = 0

/** Bounds concurrent off-thread thumbnail decodes and drops abandoned waiters immediately on abort. */
export function acquireThumbnailDecodeSlot(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  if (activeDecodes < MAX_CONCURRENT_DECODES) {
    activeDecodes += 1
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const finish = (granted: boolean): void => {
      queuedDecodeSlots.delete(grant)
      signal.removeEventListener('abort', onAbort)
      resolve(granted)
    }
    const grant = (): void => {
      if (signal.aborted) {
        finish(false)
        return
      }
      activeDecodes += 1
      finish(true)
    }
    const onAbort = (): void => finish(false)
    queuedDecodeSlots.add(grant)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function releaseThumbnailDecodeSlot(): void {
  activeDecodes = Math.max(0, activeDecodes - 1)
  while (activeDecodes < MAX_CONCURRENT_DECODES && queuedDecodeSlots.size > 0) {
    queuedDecodeSlots.values().next().value?.()
  }
}
