import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { spawnHeavyWorker } from '../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../shared/workspace-disk-space/workspace-space-types'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import {
  assertWslBridgePathOnline,
  wslBridgeOfflineDistroOfPath
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type {
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
} from './workspace-space-scan-worker-protocol'
import type { ReclaimableWorkspaceTarget } from './workspace-reclaimable-bytes'

const WORKER_FILENAME = 'workspace-space-scan-worker-entry.js'
const WORKER_TIMEOUT_MS = 5 * 60_000
const IDLE_TEARDOWN_MS = 10_000
const RECLAIMABLE_RESPONSE_GRACE_MS = 1_000

function workerEntryPath(): string {
  return resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
}

function spawnScanWorker(path: string): HostedWorkerThread {
  return spawnHeavyWorker(path, { name: 'orca-workspace-space-scan' })
}

function createInteractiveWorker(): HostedWorkerThread {
  const path = workerEntryPath()
  if (!existsSync(path)) {
    throw new Error(`Workspace space scan worker entry not found: ${path}`)
  }
  return spawnScanWorker(path)
}

type ScanQueue = WorkerThreadRequestQueue<
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
>

let scanQueue: ScanQueue | undefined
let reclaimableQueue: ScanQueue | undefined

function createQueue(factory: () => HostedWorkerThread): ScanQueue {
  return new WorkerThreadRequestQueue({
    factory,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    awaitRetirement: true,
    createUnavailableError: (message) =>
      new Error(`Workspace space worker unavailable: ${message}`),
    describeTimeout: (timeoutMs) => `Workspace space worker timed out after ${timeoutMs}ms`,
    describeExit: (code) => `Workspace space worker exited with code ${code}`,
    describeCrashLoop: (error) => `Workspace space worker crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.warn('[workspace-space] Scan worker unavailable:', error)
  })
}

export async function scanLocalWorkspaceSpaceWorktreeViaWorker(
  repo: Repo,
  worktree: Worktree,
  scannedAt: number,
  duOutput: string | null,
  signal?: AbortSignal
): Promise<WorkspaceSpaceWorktree> {
  // The worker can't see the offline bridge (its own module state): refuse before dispatch.
  assertWslBridgePathOnline(worktree.path)
  const response = await (scanQueue ??= createQueue(createInteractiveWorker)).dispatch(
    (id) => ({ id, repo, worktree, scannedAt, duOutput }),
    WORKER_TIMEOUT_MS,
    signal
  )
  if (!response.ok) {
    throw new Error(response.error)
  }
  if (!('row' in response)) {
    throw new Error('Workspace space scan worker returned the wrong result')
  }
  return response.row
}

export async function measureReclaimableBytesViaWorker(
  target: ReclaimableWorkspaceTarget,
  budgetMs: number,
  signal: AbortSignal
): Promise<number | null> {
  // An offline bridge project's size is unknown rather than read over 9P in the worker.
  if (wslBridgeOfflineDistroOfPath(target.path)) {
    return null
  }
  try {
    signal.throwIfAborted()
    const deadline = performance.now() + budgetMs
    if (!reclaimableQueue) {
      const path = workerEntryPath()
      const available = await withTimeout(
        access(path).then(() => true),
        budgetMs,
        false
      )
      if (!available) {
        return null
      }
      reclaimableQueue ??= createQueue(() => spawnScanWorker(path))
    }
    const remainingMs = Math.floor(deadline - performance.now())
    if (remainingMs <= 0) {
      return null
    }
    const response = await reclaimableQueue.dispatch(
      (id) => ({ id, kind: 'reclaimable', target, budgetMs: remainingMs }),
      remainingMs + RECLAIMABLE_RESPONSE_GRACE_MS,
      signal
    )
    return response.ok && 'bytes' in response ? response.bytes : null
  } catch {
    return null
  }
}
