import type { TransferListItem, Worker } from 'node:worker_threads'

export class WorkerThreadTimeoutError extends Error {
  override readonly name = 'WorkerThreadTimeoutError'
}

export function workerTimeoutError(
  options: { describeTimeout: (ms: number) => string },
  ms: number
): WorkerThreadTimeoutError {
  return new WorkerThreadTimeoutError(options.describeTimeout(ms))
}

export type WorkerRequestTransport = Pick<Worker, 'unref' | 'postMessage' | 'terminate'> & {
  on(...args: Parameters<Worker['on']>): unknown
  off(...args: Parameters<Worker['off']>): unknown
  removeAllListeners(): unknown
}

export type WorkerThreadFactory = () => WorkerRequestTransport

export type WorkerThreadRequestQueueOptions<TRequest> = {
  name?: string
  factory: WorkerThreadFactory
  idleTeardownMs: number
  /** Consecutive deaths after which the remaining queue is failed rather than respawned. */
  maxConsecutiveDeaths: number
  /** Omit for an unbounded queue. */
  queueCap?: { maxQueuedCalls: number; describeFull: (request: TRequest) => string }
  /** Progress messages restart the active call deadline without settling it. */
  isProgress?: (message: { id: number }) => boolean
  createUnavailableError: (message: string) => Error
  describeTimeout: (timeoutMs: number) => string
  describeExit: (code: number) => string
  describeCrashLoop: (lastError: string) => string
  /** Called only on the first spawn failure. */
  onUnavailable: (error: unknown) => void
  /** A queued request may have been superseded while another request ran. */
  stillWanted?: (request: TRequest) => boolean
  /** Optional transfer list passed to `worker.postMessage` to move buffers zero-copy. */
  getTransferList?: (request: TRequest) => readonly TransferListItem[]
  /** When true, `timeoutMs` bounds queued wait plus active run time. */
  deadlineIncludesQueue?: boolean
  /** Refuse new work until the terminated worker exits; native calls can delay its exit. */
  awaitRetirement?: boolean
}

export type WorkerThreadRequestOwner = { readonly signal: AbortSignal }

export type WorkerQueueOwnerFailures = { consecutiveDeaths: number; refused: Error | null }

export type WorkerQueuePendingCall<TRequest, TResponse> = {
  request: TRequest
  timeoutMs: number
  deadlineAt?: number
  resolve: (value: TResponse) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout | null
  signal?: AbortSignal
  owner?: WorkerThreadRequestOwner
  /** An abort only withdraws the call while it waits; a running one finishes, so no thread retires. */
  abortWhileQueuedOnly?: boolean
  /** Send only if this exact worker instance is still live; never spawn a replacement. */
  targetWorker?: WorkerRequestTransport
  cleanupAbort: () => void
}
