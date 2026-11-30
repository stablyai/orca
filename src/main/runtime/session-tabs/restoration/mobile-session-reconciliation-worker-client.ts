import { existsSync } from 'node:fs'
import { spawnHeavyWorker } from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import {
  reconcileMobileSessionBatch,
  type MobileSessionReconciliationBatchInput,
  type MobileSessionReconciliationBatchResult
} from './mobile-session-reconciliation-batch'
import type {
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
} from './mobile-session-reconciliation-worker-protocol'

const WORKER_FILENAME = 'mobile-session-reconciliation-worker-entry.js'
const WORKER_TIMEOUT_MS = 15_000
const IDLE_TEARDOWN_MS = 30_000

/** Avoid worker IPC overhead on single-workspace steady-state syncs. */
export const MOBILE_RECONCILIATION_WORKER_MIN_BATCH = 8

let loggedFallback = false

function logFallbackOnce(reason: unknown): void {
  if (loggedFallback) {
    return
  }
  loggedFallback = true
  console.warn(
    '[mobile-session-tabs] Reconciliation worker unavailable; falling back in-process:',
    reason
  )
}

function createWorker(): HostedWorkerThread {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  if (!existsSync(path)) {
    throw new Error(`Mobile session reconciliation worker entry not found: ${path}`)
  }
  return spawnHeavyWorker(path, { name: 'orca-mobile-session-reconciliation' })
}

let queue: WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> | null = null

function getQueue(): WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> {
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    awaitRetirement: true,
    createUnavailableError: (message) =>
      new Error(`Mobile session reconciliation worker unavailable: ${message}`),
    describeTimeout: (timeoutMs) =>
      `Mobile session reconciliation worker timed out after ${timeoutMs}ms`,
    describeExit: (code) => `Mobile session reconciliation worker exited with code ${code}`,
    describeCrashLoop: (error) =>
      `Mobile session reconciliation worker crashed repeatedly: ${error}`,
    onUnavailable: (error) => logFallbackOnce(error)
  })
  return queue
}

export async function reconcileMobileSessionBatchOffMain(
  batch: MobileSessionReconciliationBatchInput
): Promise<MobileSessionReconciliationBatchResult> {
  try {
    const response = await getQueue().dispatch((id) => ({ id, batch }), WORKER_TIMEOUT_MS)
    if (!response.ok) {
      throw new Error(response.error)
    }
    loggedFallback = false
    return response.result
  } catch (error) {
    logFallbackOnce(error)
    return reconcileMobileSessionBatch(batch)
  }
}
