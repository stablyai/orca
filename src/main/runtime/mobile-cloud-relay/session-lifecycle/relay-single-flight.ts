/** Concurrent calls share one in-flight run; the next call after it settles starts a new one. */
export function singleFlight<T>(run: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | null = null
  return () =>
    (inFlight ??= run().finally(() => {
      inFlight = null
    }))
}
