import type { OrchestrationDb } from '../db/orchestration-db'

type ChartRunListener = (runId?: string) => void

const listenersByDb = new WeakMap<OrchestrationDb, Set<ChartRunListener>>()

export function notifyChartRunChanged(db: OrchestrationDb, runId?: string): void {
  const listeners = listenersByDb.get(db)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener(runId)
  }
}

export function subscribeChartRunChanges(
  db: OrchestrationDb,
  listener: ChartRunListener
): () => void {
  let listeners = listenersByDb.get(db)
  if (!listeners) {
    listeners = new Set()
    listenersByDb.set(db, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      listenersByDb.delete(db)
    }
  }
}
