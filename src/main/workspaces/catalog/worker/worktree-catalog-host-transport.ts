import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import type {
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

export type WorktreeCatalogWorkerSpawner = () => HostedWorkerThread

type ResponseHandler = (response: WorktreeCatalogWorkerResponse) => void
type ExitListener = (error: Error) => void

let spawner: WorktreeCatalogWorkerSpawner | null = null
let worker: HostedWorkerThread | null = null
let nextReqId = 1

const responseHandlers = new Set<ResponseHandler>()
const exitListeners = new Set<ExitListener>()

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

export function onWorktreeCatalogWorkerExit(listener: ExitListener): () => void {
  exitListeners.add(listener)
  return () => {
    exitListeners.delete(listener)
  }
}

export function allocateWorktreeCatalogReqId(): number {
  return nextReqId++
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
    for (const listener of exitListeners) {
      listener(error)
    }
  })
  return instance
}

export function postToWorktreeCatalogWorker(message: WorktreeCatalogWorkerRequest): void {
  getOrCreateWorker().postMessage(message)
}
