// What else must happen when a worker reaches its final state (stops, finishes, fails), run after
// the transaction that recorded it: observers never run inside a lifecycle write.

type SettleObserver = (dispatchId: string) => void

const observers = new Set<SettleObserver>()

/** Registers an observer; returns its removal. */
export function onWorkerSettled(observer: SettleObserver): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

/** Called by the lifecycle writer for a worker's final transition. */
export function noteWorkerSettled(dispatchId: string): void {
  if (observers.size === 0) {
    return
  }
  setImmediate(() => {
    for (const observer of observers) {
      try {
        observer(dispatchId)
      } catch (error) {
        console.warn('[orchestration] a worker settle observer failed', dispatchId, error)
      }
    }
  })
}
