import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import type {
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

export type WorktreeCatalogWorkerSpawner = () => HostedWorkerThread

type ResponseHandler = (response: WorktreeCatalogWorkerResponse) => void
type LifecycleListener = () => void

let spawner: WorktreeCatalogWorkerSpawner | null = null
let worker: HostedWorkerThread | null = null
let nextReqId = 1

const responseHandlers = new Set<ResponseHandler>()
const exitListeners = new Set<LifecycleListener>()
const pendingRpcs = new Map<
  number,
  { resolve: (value: never) => void; reject: (error: Error) => void }
>()

export function setWorktreeCatalogWorkerSpawner(next: WorktreeCatalogWorkerSpawner | null): void {
  spawner = next
  if (worker) {
    const old = worker
    worker = null
    void old.terminate()
  }
}

export function isWorktreeCatalogHostAvailable(): boolean {
  return spawner !== null
}

export function hasLiveWorktreeCatalogWorker(): boolean {
  return worker !== null
}

export function onWorktreeCatalogResponse(handler: ResponseHandler): () => void {
  responseHandlers.add(handler)
  return () => {
    responseHandlers.delete(handler)
  }
}

export function onWorktreeCatalogWorkerExit(listener: LifecycleListener): () => void {
  exitListeners.add(listener)
  return () => {
    exitListeners.delete(listener)
  }
}

export function allocateWorktreeCatalogReqId(): number {
  return nextReqId++
}

export function registerWorktreeCatalogRpc<T>(reqId: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pendingRpcs.set(reqId, {
      resolve: resolve as (value: never) => void,
      reject
    })
  })
}

export function resolveWorktreeCatalogRpc<T>(reqId: number, value: T): void {
  const pending = pendingRpcs.get(reqId)
  if (pending) {
    pendingRpcs.delete(reqId)
    ;(pending.resolve as (v: T) => void)(value)
  }
}

export function rejectWorktreeCatalogRpc(reqId: number, error: Error): void {
  const pending = pendingRpcs.get(reqId)
  if (pending) {
    pendingRpcs.delete(reqId)
    pending.reject(error)
  }
}

function getOrCreateWorker(): HostedWorkerThread {
  if (worker) {
    return worker
  }
  if (!spawner) {
    throw new Error('Worktree catalog utility host is not installed')
  }
  const instance = spawner()
  worker = instance
  instance.on('message', (message: WorktreeCatalogWorkerResponse, release?: () => void) => {
    try {
      for (const handler of responseHandlers) {
        handler(message)
      }
    } finally {
      release?.()
    }
  })
  instance.on('error', (error) => {
    console.warn(
      '[worktree-catalog-host] worker error:',
      error instanceof Error ? error.message : String(error)
    )
  })
  instance.once('exit', (code) => {
    if (worker !== instance) {
      return
    }
    worker = null
    const error = new Error(`Worktree catalog utility worker exited (code=${code})`)
    for (const [reqId, pending] of pendingRpcs) {
      pendingRpcs.delete(reqId)
      pending.reject(error)
    }
    for (const listener of exitListeners) {
      listener()
    }
  })
  return instance
}

export function postToWorktreeCatalogWorker(message: WorktreeCatalogWorkerRequest): void {
  getOrCreateWorker().postMessage(message)
}
