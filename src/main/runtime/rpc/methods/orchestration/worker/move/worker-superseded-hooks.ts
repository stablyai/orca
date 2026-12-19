import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'

/** A remote worker this coordinator replaced: its server's conversation and Dispatch. */
export type SupersededWorker = { conversationId: string; dispatchId: string }

type SupersededHook = (db: OrchestrationDb, worker: SupersededWorker) => void

const hooks: SupersededHook[] = []

/** Other parts of the coordinator (account relay tokens) end what they gave a worker once it is replaced. */
export function onWorkerSuperseded(hook: SupersededHook): () => void {
  hooks.push(hook)
  return () => {
    const at = hooks.indexOf(hook)
    if (at !== -1) {
      hooks.splice(at, 1)
    }
  }
}

export function noteWorkerSuperseded(db: OrchestrationDb, worker: SupersededWorker): void {
  for (const hook of hooks) {
    try {
      hook(db, worker)
    } catch (error) {
      console.warn('[orchestration] a superseded-worker hook failed', worker, error)
    }
  }
}

/** A worker a move or resume placed on a paired server, and the branch it continues on there. */
export type PlacedWorker = { conversationId: string; dispatchId: string; branch: string | null }

type PlacedHook = (db: OrchestrationDb, worker: PlacedWorker) => void

const placedHooks: PlacedHook[] = []

/** Other coordinator parts (push binding of account relay tokens) learn the new worker's branch. */
export function onWorkerPlacedByMove(hook: PlacedHook): () => void {
  placedHooks.push(hook)
  return () => {
    const at = placedHooks.indexOf(hook)
    if (at !== -1) {
      placedHooks.splice(at, 1)
    }
  }
}

export function noteWorkerPlacedByMove(db: OrchestrationDb, worker: PlacedWorker): void {
  for (const hook of placedHooks) {
    try {
      hook(db, worker)
    } catch (error) {
      console.warn('[orchestration] a moved-worker hook failed', worker, error)
    }
  }
}

/** A finished move or resume: the hosts on either side (null: this coordinator) and the turn. */
export type MovedWorker = {
  taskId: string
  fromDispatchId: string
  toDispatchId: string
  fromEnvironmentId: string | null
  /** Where it ran before, by name. */
  fromName: string
  toEnvironmentId: string | null
  toName: string | null
  kind: 'moving' | 'resuming'
  /** The archived turn it continued from; null when there was none and the Task started over. */
  turn: number | null
}

type MovedHook = (db: OrchestrationDb, worker: MovedWorker) => void

const movedHooks: MovedHook[] = []

/** The fleet log learns each move once it finished. */
export function onWorkerMoved(hook: MovedHook): () => void {
  movedHooks.push(hook)
  return () => {
    const at = movedHooks.indexOf(hook)
    if (at !== -1) {
      movedHooks.splice(at, 1)
    }
  }
}

export function noteWorkerMoved(db: OrchestrationDb, worker: MovedWorker): void {
  for (const hook of movedHooks) {
    try {
      hook(db, worker)
    } catch (error) {
      console.warn('[orchestration] a worker-moved hook failed', worker.taskId, error)
    }
  }
}
