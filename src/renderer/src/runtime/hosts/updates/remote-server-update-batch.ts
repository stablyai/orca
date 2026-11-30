export async function runRemoteServerUpdateBatch<T>(
  items: readonly T[],
  maxConcurrent: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  const pending = [...items]
  const workers = Array.from(
    { length: Math.min(Math.max(1, maxConcurrent), pending.length) },
    async () => {
      while (pending.length > 0) {
        const item = pending.shift()
        if (item !== undefined) {
          await worker(item)
        }
      }
    }
  )
  await Promise.all(workers)
}
