/** One caller's share of a shared wake, bounded by that caller's own abort and deadline. */
export function joinWithin<T>(
  woken: Promise<T>,
  bounds: { signal?: AbortSignal; timeoutMs?: number }
): Promise<T> {
  const { signal, timeoutMs } = bounds
  if (!signal && !(timeoutMs && timeoutMs > 0)) {
    return woken
  }
  return new Promise((resolve, reject) => {
    const settle = (outcome: { value: T } | { error: unknown }): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if ('value' in outcome) {
        resolve(outcome.value)
      } else {
        reject(outcome.error)
      }
    }
    const onAbort = (): void => settle({ error: signal?.reason ?? new Error('request_aborted') })
    const timer =
      timeoutMs && timeoutMs > 0
        ? setTimeout(() => settle({ error: new Error('timeout') }), timeoutMs)
        : undefined
    // Observed before an early abort, so a shared wake's later failure is never unhandled.
    woken.then(
      (value) => settle({ value }),
      (error: unknown) => settle({ error })
    )
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
