export async function runRemoteServerUpdateBatch<T>(
  entries: readonly T[],
  maxConcurrent: number,
  worker: (entry: T) => Promise<void>,
  /** Once true, workers take no more entries; the ones already running finish. */
  stop?: () => boolean
): Promise<void> {
  const pending = [...entries]
  const workers = Array.from(
    { length: Math.min(Math.max(1, maxConcurrent), pending.length) },
    async () => {
      while (pending.length > 0 && !stop?.()) {
        const entry = pending.shift()
        if (entry !== undefined) {
          await worker(entry)
        }
      }
    }
  )
  await Promise.all(workers)
}
