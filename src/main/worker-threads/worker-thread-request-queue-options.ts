import type { Transferable } from 'node:worker_threads'
import type { WorkerThreadFactory } from './worker-thread-transport'

export type WorkerThreadRequestQueueOptions<TRequest> = {
  factory: WorkerThreadFactory
  idleTeardownMs: number
  /** Consecutive deaths after which the remaining queue is failed rather than respawned. */
  maxConsecutiveDeaths: number
  countSpawnFailures?: boolean
  /** Allow one demand-driven retry after an owner's crash loop cools off. */
  ownerCrashRetryMs?: number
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
  /** Refuse new work until the terminated worker exits; native calls can delay its exit. */
  awaitRetirement?: boolean
  transferList?: (request: TRequest) => readonly Transferable[]
}

export type WorkerThreadRequestOwner = { readonly signal: AbortSignal }
