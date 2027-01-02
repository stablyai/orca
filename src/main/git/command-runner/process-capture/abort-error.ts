export function createAbortError(): Error {
  const error = new Error('The operation was aborted.')
  error.name = 'AbortError'
  return error
}

/** Bound one caller's wait without cancelling a shared promise for other consumers. */
export function raceWithSignal<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  timeoutError: () => Error
): Promise<T> {
  if (signal.aborted) {
    void operation.catch(() => {})
    return Promise.reject(timeoutError())
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (settle: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      settle()
    }
    const onAbort = (): void => finish(() => reject(timeoutError()))
    signal.addEventListener('abort', onAbort, { once: true })
    void operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

export function isDeadlineAbortError(
  signal: AbortSignal | undefined,
  deadlineAt: number | undefined,
  error: unknown
): boolean {
  if (signal?.aborted) {
    return true
  }
  if (deadlineAt === undefined || Date.now() < deadlineAt || !error || typeof error !== 'object') {
    return false
  }
  return (
    (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    Reflect.get(error, 'killed') === true ||
    Reflect.get(error, 'code') === 'ABORT_ERR' ||
    Reflect.get(error, 'code') === 'ETIMEDOUT'
  )
}
