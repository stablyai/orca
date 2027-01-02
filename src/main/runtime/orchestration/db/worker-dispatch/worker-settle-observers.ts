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

/** How a Dispatch here, or one a fleet host owns for this Orca, ended. */
export type DispatchSettlement = { dispatchId: string; outcome: 'succeeded' | 'failed' }

type DispatchObserver = (settled: DispatchSettlement) => void

const dispatchObservers = new Set<DispatchObserver>()

export function onDispatchSettled(observer: DispatchObserver): () => void {
  dispatchObservers.add(observer)
  return () => dispatchObservers.delete(observer)
}

/** Called once a Dispatch's settled state is written; observers run after the write's transaction. */
export function noteDispatchSettled(settled: DispatchSettlement): void {
  if (dispatchObservers.size === 0) {
    return
  }
  setImmediate(() => {
    for (const observer of dispatchObservers) {
      try {
        observer(settled)
      } catch (error) {
        console.warn('[orchestration] a dispatch settle observer failed', settled.dispatchId, error)
      }
    }
  })
}
