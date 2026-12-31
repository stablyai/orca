import type {
  MarkdownPreviewWorkerRequest,
  MarkdownPreviewWorkerResult
} from './markdown-preview-document-types'

type PooledWorkerTransport = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>

const WORKER_IDLE_TERMINATE_MS = 60_000

let sharedWorker: Worker | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let nextDocId = 1
const clients = new Map<number, PooledWorkerTransport>()

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleTerminate(): void {
  clearIdleTimer()
  if (clients.size > 0 || !sharedWorker) {
    return
  }
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (clients.size === 0 && sharedWorker) {
      const worker = sharedWorker
      sharedWorker = null
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
    }
  }, WORKER_IDLE_TERMINATE_MS)
}

function ensureSharedWorker(): Worker {
  clearIdleTimer()
  if (sharedWorker) {
    return sharedWorker
  }
  const worker = new Worker(new URL('./markdown-preview-document.worker.ts', import.meta.url), {
    type: 'module'
  })
  worker.onmessage = (event: MessageEvent<MarkdownPreviewWorkerResult>) => {
    const docId = event.data.docId ?? 0
    clients.get(docId)?.onmessage?.call(worker, event)
  }
  worker.onerror = (event: ErrorEvent) => {
    if (sharedWorker === worker) {
      sharedWorker = null
    }
    clearIdleTimer()
    worker.onmessage = null
    worker.onerror = null
    worker.terminate()
    const activeClients = [...clients.values()]
    clients.clear()
    for (const client of activeClients) {
      client.onerror?.call(worker, event)
    }
  }
  sharedWorker = worker
  return worker
}

/** Acquires a virtual document slot on the shared Markdown preview worker (terminated 60s after all previews close). */
export function acquireSharedMarkdownPreviewWorker(): PooledWorkerTransport {
  const docId = nextDocId++
  const worker = ensureSharedWorker()
  let released = false

  const transport: PooledWorkerTransport = {
    onmessage: null,
    onerror: null,
    postMessage: (message: MarkdownPreviewWorkerRequest) => {
      if (released || sharedWorker !== worker) {
        throw new Error('Preview worker unavailable.')
      }
      worker.postMessage({ ...message, docId })
    },
    terminate: () => {
      if (released) {
        return
      }
      released = true
      clients.delete(docId)
      transport.onmessage = null
      transport.onerror = null
      if (sharedWorker === worker) {
        try {
          worker.postMessage({
            id: 0,
            docId,
            type: 'dispose'
          } satisfies MarkdownPreviewWorkerRequest)
        } catch {
          // Worker may already be terminating.
        }
      }
      scheduleIdleTerminate()
    }
  }
  clients.set(docId, transport)
  return transport
}
