/** Rejects with the signal's reason, immediately when the signal is already aborted. */
export function abortRejection(signal: AbortSignal): Promise<never> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('aborted'))
  }
  return new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), {
      once: true
    })
  })
}
