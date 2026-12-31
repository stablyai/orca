import type {
  CsvWorkerCommand,
  CsvWorkerResponse,
  CsvWorkerValue
} from './csv-preview-worker-protocol'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'

const SHARED_WORKER_IDLE_TERMINATE_MS = 30_000

type PendingRequest = {
  owner: CsvPreviewWorkerClient
  resolve: (value: CsvWorkerValue) => void
  reject: (error: Error) => void
}

let sharedWorker: Worker | null = null
let sharedIdleTimer: ReturnType<typeof setTimeout> | null = null
let nextRequestId = 0
let nextJobId = 0
const sharedPending = new Map<number, PendingRequest>()
const activeIndexJobs = new Set<number>()

function clearSharedIdleTimer(): void {
  if (sharedIdleTimer !== null) {
    clearTimeout(sharedIdleTimer)
    sharedIdleTimer = null
  }
}

function scheduleSharedWorkerIdleTerminate(): void {
  clearSharedIdleTimer()
  if (!sharedWorker || sharedPending.size > 0 || activeIndexJobs.size > 0) {
    return
  }
  sharedIdleTimer = setTimeout(() => {
    sharedIdleTimer = null
    if (!sharedWorker || sharedPending.size > 0 || activeIndexJobs.size > 0) {
      return
    }
    sharedWorker.terminate()
    sharedWorker = null
  }, SHARED_WORKER_IDLE_TERMINATE_MS)
}

function resetSharedWorker(error: Error): void {
  clearSharedIdleTimer()
  const worker = sharedWorker
  sharedWorker = null
  worker?.terminate()
  activeIndexJobs.clear()
  const pending = [...sharedPending.values()]
  sharedPending.clear()
  for (const request of pending) {
    request.reject(error)
  }
}

function ensureSharedWorker(): Worker {
  clearSharedIdleTimer()
  if (sharedWorker) {
    return sharedWorker
  }
  const worker = new Worker(new URL('./csv-preview.worker.ts', import.meta.url), {
    type: 'module'
  })
  worker.onmessage = (event: MessageEvent<CsvWorkerResponse>) => {
    const response = event.data
    const request = sharedPending.get(response.id)
    sharedPending.delete(response.id)
    if (request) {
      if (response.ok) {
        request.resolve(response.value)
      } else {
        request.reject(
          response.code ? new CsvPreviewError(response.code) : new Error(response.error)
        )
      }
    }
    scheduleSharedWorkerIdleTerminate()
  }
  worker.onerror = () => resetSharedWorker(new CsvPreviewError('worker-failed'))
  worker.onmessageerror = () => resetSharedWorker(new CsvPreviewError('worker-unreadable-response'))
  sharedWorker = worker
  return worker
}

export class CsvPreviewWorkerClient {
  private readonly ownedJobIds = new Set<number>()
  private closed = false

  allocateJobId(): number {
    return ++nextJobId
  }

  request(command: CsvWorkerCommand): Promise<CsvWorkerValue> {
    if (this.closed) {
      return Promise.reject(new CsvPreviewError('canceled'))
    }
    const worker = ensureSharedWorker()
    const id = ++nextRequestId
    if (command.kind === 'init') {
      this.ownedJobIds.add(command.jobId)
      activeIndexJobs.add(command.jobId)
    }
    const releaseJob = (): void => {
      if (command.kind === 'finish' || command.kind === 'cancel') {
        this.ownedJobIds.delete(command.jobId)
        activeIndexJobs.delete(command.jobId)
      }
    }
    return new Promise((resolve, reject) => {
      sharedPending.set(id, {
        owner: this,
        resolve: (value) => {
          releaseJob()
          resolve(value)
        },
        reject: (error) => {
          if ('jobId' in command) {
            this.ownedJobIds.delete(command.jobId)
            activeIndexJobs.delete(command.jobId)
          }
          reject(error)
        }
      })
      try {
        worker.postMessage({ id, command }, 'bytes' in command ? [command.bytes.buffer] : [])
      } catch (error) {
        sharedPending.delete(id)
        if ('jobId' in command) {
          this.ownedJobIds.delete(command.jobId)
          activeIndexJobs.delete(command.jobId)
        }
        scheduleSharedWorkerIdleTerminate()
        reject(error)
      }
    })
  }

  close(error = new CsvPreviewError('canceled')): void {
    this.closed = true
    for (const [id, request] of sharedPending) {
      if (request.owner === this) {
        sharedPending.delete(id)
        request.reject(error)
      }
    }
    for (const jobId of this.ownedJobIds) {
      activeIndexJobs.delete(jobId)
      if (sharedWorker) {
        try {
          sharedWorker.postMessage({ id: ++nextRequestId, command: { kind: 'cancel', jobId } })
        } catch {
          // Worker is already shutting down.
        }
      }
    }
    this.ownedJobIds.clear()
    scheduleSharedWorkerIdleTerminate()
  }
}
