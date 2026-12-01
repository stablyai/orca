import { access } from 'node:fs/promises'
import {
  heavyWorkersPauseMessage,
  spawnHeavyWorker
} from '../../../utility-worker-host/heavy-worker-spawn'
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
} from './mobile-session-reconciliation-core'
import type {
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
} from './mobile-session-reconciliation-worker-protocol'

const WORKER_FILENAME = 'mobile-session-reconciliation-worker-entry.js'
const WORKER_TIMEOUT_MS = 15_000
const IDLE_TEARDOWN_MS = 30_000
// Cap frames per postMessage so structured-cloning a 1,900-workspace startup batch never stalls main.
const MAX_OFFLOAD_CHUNK_FRAMES = 400

let cachedWorkerPathPromise: Promise<string | null> | null = null
let resolvedWorkerPath: string | null = null

function resolveWorkerPathAsync(): Promise<string | null> {
  if (!cachedWorkerPathPromise) {
    const candidate = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      WORKER_FILENAME
    )
    cachedWorkerPathPromise = access(candidate).then(
      () => {
        resolvedWorkerPath = candidate
        return candidate
      },
      () => null
    )
  }
  return cachedWorkerPathPromise
}

function createWorker(): HostedWorkerThread {
  if (!resolvedWorkerPath) {
    throw new Error(`Mobile session reconciliation worker entry not found: ${WORKER_FILENAME}`)
  }
  return spawnHeavyWorker(resolvedWorkerPath, { name: 'orca-mobile-session-reconcile' })
}

let queue: WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> | null = null
let loggedFallback = false

function getQueue(): WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> {
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    awaitRetirement: false,
    createUnavailableError: (message) =>
      new Error(`Mobile session reconciliation worker unavailable: ${message}`),
    describeTimeout: (timeoutMs) =>
      `Mobile session reconciliation worker timed out after ${timeoutMs}ms`,
    describeExit: (code) => `Mobile session reconciliation worker exited with code ${code}`,
    describeCrashLoop: (error) =>
      `Mobile session reconciliation worker crashed repeatedly: ${error}`,
    onUnavailable: (error) =>
      console.warn('[mobile-session-tabs] Reconciliation worker unavailable:', error)
  })
  return queue
}

function sliceBatchInput(
  input: MobileSessionReconciliationBatchInput,
  start: number,
  end: number
): MobileSessionReconciliationBatchInput {
  const frames = input.frames.slice(start, end)
  const worktrees = new Set(frames.map((frame) => frame.worktree))
  const pickRecord = <T>(record: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!record) {
      return undefined
    }
    let picked: Record<string, T> | undefined
    for (const worktree of worktrees) {
      if (worktree in record) {
        picked ??= {}
        picked[worktree] = record[worktree]!
      }
    }
    return picked
  }
  const existingByWorktree = pickRecord(input.existingByWorktree)
  const acceptedByWorktree = pickRecord(input.acceptedByWorktree)
  const preservedTabsByWorktree = pickRecord(input.preservedTabsByWorktree)
  const publishedSnapshots = input.publishedSnapshots?.filter((snap) =>
    worktrees.has(snap.worktree)
  )
  return {
    frames,
    ...(publishedSnapshots?.length ? { publishedSnapshots } : {}),
    includeTitlePublisher: input.includeTitlePublisher,
    ...(existingByWorktree ? { existingByWorktree } : {}),
    ...(acceptedByWorktree ? { acceptedByWorktree } : {}),
    ...(preservedTabsByWorktree ? { preservedTabsByWorktree } : {}),
    deferStoreFinalization: input.deferStoreFinalization
  }
}

export async function reconcileMobileSessionBatchOffMain(
  input: MobileSessionReconciliationBatchInput
): Promise<MobileSessionReconciliationBatchResult> {
  const workerPath = await resolveWorkerPathAsync()
  if (heavyWorkersPauseMessage() !== null || !workerPath) {
    if (!loggedFallback) {
      loggedFallback = true
      console.warn(
        '[mobile-session-tabs] Reconciliation utility worker unavailable; falling back in-process.'
      )
    }
    return reconcileMobileSessionBatch(input)
  }
  try {
    const workerQueue = getQueue()
    if (input.frames.length <= MAX_OFFLOAD_CHUNK_FRAMES) {
      const response = await workerQueue.dispatch((id) => ({ id, input }), WORKER_TIMEOUT_MS)
      if (!response.ok) {
        throw new Error(response.error)
      }
      return response.result
    }
    const outcomes: MobileSessionReconciliationBatchResult['outcomes'] = []
    for (let start = 0; start < input.frames.length; start += MAX_OFFLOAD_CHUNK_FRAMES) {
      if (start > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      const chunk = sliceBatchInput(input, start, start + MAX_OFFLOAD_CHUNK_FRAMES)
      const response = await workerQueue.dispatch((id) => ({ id, input: chunk }), WORKER_TIMEOUT_MS)
      if (!response.ok) {
        throw new Error(response.error)
      }
      for (const outcome of response.result.outcomes) {
        outcomes.push(
          outcome.kind === 'commit' && outcome.reuseFrameIndex !== undefined
            ? { ...outcome, reuseFrameIndex: outcome.reuseFrameIndex + start }
            : outcome
        )
      }
    }
    return { outcomes }
  } catch (error: unknown) {
    console.warn(
      '[mobile-session-tabs] Reconciliation utility worker failed; falling back in-process:',
      error
    )
    return reconcileMobileSessionBatch(input)
  }
}
