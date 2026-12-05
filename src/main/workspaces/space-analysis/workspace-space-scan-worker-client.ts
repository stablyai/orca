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

const WORKER_FILENAME = 'workspace-space-scan-worker-entry.js'
const WORKER_TIMEOUT_MS = 5 * 60_000
const RECLAIMABLE_SIZE_TIMEOUT_MS = 2_500
const IDLE_TEARDOWN_MS = 10_000

function createWorker(): HostedWorkerThread {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  return spawnHeavyWorker(path, { name: 'orca-workspace-space-scan' })
}

type ScanQueue = WorkerThreadRequestQueue<
  WorkspaceSpaceScanWorkerRequest,
  WorkspaceSpaceScanWorkerResponse
>

let scanQueue: ScanQueue | undefined
let measurementQueue: ScanQueue | undefined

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
    (id) => ({ id, kind: 'scan', repo, worktree, scannedAt, duOutput }),
    WORKER_TIMEOUT_MS,
    signal
  )
  if (!response.ok) {
    throw new Error(response.error)
  }
  if (!('row' in response)) {
    throw new Error('Workspace space worker did not return a scan row')
  }
  return response.row
}

export async function measureWorkspaceReclaimableSizeViaWorker(
  path: string,
  budgetMs: number,
  signal?: AbortSignal
): Promise<number | undefined> {
  // A cleanup timeout must never retire the worker serving interactive storage scans.
  const timeoutMs = Math.min(RECLAIMABLE_SIZE_TIMEOUT_MS, budgetMs)
  const deadline = AbortSignal.timeout(timeoutMs)
  const measurementSignal = signal ? AbortSignal.any([deadline, signal]) : deadline
  try {
    measurementSignal.throwIfAborted()
    let windowsInventory: string | undefined
    if (process.platform === 'win32') {
      const { readWindowsWorkspaceInventory } = await import('./workspace-space-windows-inventory')
      windowsInventory = await readWindowsWorkspaceInventory(path, timeoutMs, measurementSignal)
      if (windowsInventory === undefined) {
        return undefined
      }
    }
    const response = await (measurementQueue ??= createQueue()).dispatch(
      (id) => ({ id, kind: 'measure-reclaimable', path, windowsInventory }),
      timeoutMs,
      measurementSignal
    )
    return response.ok && 'sizeBytes' in response ? response.sizeBytes : undefined
  } catch {
    return undefined
  }
}
