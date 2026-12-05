import { existsSync } from 'node:fs'
import { spawnHeavyWorker } from '../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../../../shared/workspace-disk-space/workspace-space-types'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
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

function createWorker(): HostedWorkerThread {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  if (!existsSync(path)) {
    throw new Error(`Workspace space scan worker entry not found: ${path}`)
  }
  return spawnHeavyWorker(path, { name: 'orca-workspace-space-scan' })
}

type ScanQueue = WorkerThreadRequestQueue<
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
>

let scanQueue: ScanQueue | undefined
let reclaimableQueue: ScanQueue | undefined

function createQueue(): ScanQueue {
  return new WorkerThreadRequestQueue({
    factory: createWorker,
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
  const response = await (scanQueue ??= createQueue()).dispatch(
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
  targets: readonly ReclaimableWorkspaceTarget[],
  { budgetMs, signal }: { budgetMs: number; signal?: AbortSignal }
): Promise<(number | null)[] | undefined> {
  try {
    const response = await (reclaimableQueue ??= createQueue()).dispatch(
      (id) => ({ id, kind: 'reclaimable', targets, budgetMs }),
      budgetMs,
      signal
    )
    return response.ok && 'sizes' in response ? response.sizes : undefined
  } catch {
    return undefined
  }
}
