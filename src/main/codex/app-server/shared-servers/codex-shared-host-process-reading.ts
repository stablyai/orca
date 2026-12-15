/** Concurrent callers share one reading, and each reading starts after every request it serves,
 *  so a check made after a kill never gets a table read before it. One reading runs at a time,
 *  so many chats closing at once (quit, account switch) cost a few host reads, not one each. */
export function coalescedReading<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<unknown> = Promise.resolve()
  let next: Promise<T> | null = null
  return () => {
    if (!next) {
      const reading = running.then(() => {
        next = null
        return read()
      })
      next = reading
      running = reading.catch(() => {})
    }
    return next
  }
}
