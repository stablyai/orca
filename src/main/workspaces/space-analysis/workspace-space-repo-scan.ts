import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { platform } from 'node:process'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo, Worktree } from '../../../shared/worktree/types'
import type {
  WorkspaceSpaceRepoSummary,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceScanStatus,
  WorkspaceSpaceWorktree
} from '../../../shared/workspace-disk-space/workspace-space-types'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { getStoredRepoRoutingExecutionHostId } from '../execution-host/repo-execution-host'
import { getRepoOwnedWorktreeMeta } from '../catalog/worktree-metadata-ownership'
import {
  resolveFilesystemRouteForHost,
  resolveGitRouteForHost
} from '../../providers/execution-host-provider-dispatch'
import { createFolderWorktree, listRepoWorktrees } from '../catalog/repo-worktrees'
import { mergeWorktree } from '../../ipc/worktrees/metadata/worktree-metadata-merge'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import {
  WorkspaceSpaceScanCancelledError,
  classifyWorkspaceSpaceError,
  throwIfWorkspaceSpaceScanAborted,
  type AsyncLimiter
} from './workspace-space-scan-control'
import { createUnavailableWorkspaceSpaceRow } from './workspace-space-worktree-row'
import { scanLocalWorkspaceSpaceWorktreeViaWorker } from './workspace-space-scan-worker-client'
import { heavyWorkersPauseMessage } from '../../utility-worker-host/heavy-worker-spawn'

const WORKTREE_SCAN_CONCURRENCY = 3

type WorktreeListResult =
  | { ok: true; worktrees: GitWorktreeInfo[] }
  | { ok: false; status: Exclude<WorkspaceSpaceScanStatus, 'ok'>; error: string }

export type WorkspaceSpaceAnalyzeOptions = {
  signal?: AbortSignal
  scanId?: string
  hostOwnedOnly?: boolean
  onProgress?: (progress: WorkspaceSpaceScanProgress) => void
}

export type WorkspaceSpaceScanLimiters = {
  localWorktree: AsyncLimiter
}

export type WorkspaceSpaceRepoScanResult = {
  summary: WorkspaceSpaceRepoSummary
  worktrees: WorkspaceSpaceWorktree[]
}

export function summarizeWorkspaceSpaceRows(
  rows: readonly WorkspaceSpaceWorktree[]
): Pick<
  WorkspaceSpaceRepoSummary,
  'scannedWorktreeCount' | 'unavailableWorktreeCount' | 'totalSizeBytes' | 'reclaimableBytes'
> {
  let scannedWorktreeCount = 0
  let unavailableWorktreeCount = 0
  let totalSizeBytes = 0
  let reclaimableBytes = 0
  for (const row of rows) {
    if (row.status === 'ok') {
      scannedWorktreeCount += 1
    } else {
      unavailableWorktreeCount += 1
    }
    totalSizeBytes += row.sizeBytes
    reclaimableBytes += row.reclaimableBytes
  }
  return {
    scannedWorktreeCount,
    unavailableWorktreeCount,
    totalSizeBytes,
    reclaimableBytes
  }
}

async function listWorktreesForSpaceScan(
  store: RuntimeStore,
  repo: Repo,
  signal?: AbortSignal
): Promise<WorktreeListResult> {
  try {
    throwIfWorkspaceSpaceScanAborted(signal)
    if (isFolderRepo(repo)) {
      return { ok: true, worktrees: [createFolderWorktree(repo)] }
    }
    // Resolve executionHostId too, or SSH-only rows can size a same-named local path.
    const routingHostId = getStoredRepoRoutingExecutionHostId(repo)
    const route = resolveGitRouteForHost(routingHostId)
    if (route.kind === 'runtime') {
      return {
        ok: false,
        status: 'unavailable',
        error: `Host ${route.hostId} is not reachable from this process.`
      }
    }
    if (route.kind === 'ssh') {
      return {
        ok: false,
        status: 'unavailable',
        error: `SSH connection "${route.connectionId}" is not connected.`
      }
    }
    const scanRepo: Repo =
      routingHostId === LOCAL_EXECUTION_HOST_ID
        ? { ...repo, connectionId: null, executionHostId: LOCAL_EXECUTION_HOST_ID }
        : repo
    const worktrees = await listRepoWorktrees(scanRepo, {
      ...getLocalProjectWorktreeGitOptions(store, repo),
      signal
    })
    throwIfWorkspaceSpaceScanAborted(signal)
    return { ok: true, worktrees }
  } catch (error) {
    if (error instanceof WorkspaceSpaceScanCancelledError) {
      throw error
    }
    const classified = classifyWorkspaceSpaceError(error)
    return { ok: false, status: classified.status, error: classified.message }
  }
}

function reportProgress(
  progress: WorkspaceSpaceScanProgress,
  updates: Partial<WorkspaceSpaceScanProgress>,
  onProgress: WorkspaceSpaceAnalyzeOptions['onProgress']
): void {
  const completedMeasurements = updates.completedMeasurements
  Object.assign(progress, updates, { updatedAt: Date.now() })
  delete progress.completedMeasurements
  onProgress?.({
    ...progress,
    ...(completedMeasurements?.length ? { completedMeasurements } : {})
  })
}

function mergeForSpaceScan(
  repo: Repo,
  gitWorktree: GitWorktreeInfo,
  store: RuntimeStore
): Worktree {
  const worktreeId = `${repo.id}::${gitWorktree.path}`
  const executionHostId = getRepoExecutionHostId(repo)
  const repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
  const allMeta = store.getAllWorktreeMeta?.()
  const legacyMeta = store.getWorktreeMeta?.(worktreeId)
  const metaById = allMeta ?? (legacyMeta ? { [worktreeId]: legacyMeta } : {})
  const meta =
    readWorktreeMetaForHost(store, worktreeId, executionHostId) ??
    getRepoOwnedWorktreeMeta(repo, worktreeId, metaById, repoOwnerCount)
  return mergeWorktree(repo.id, gitWorktree, meta, repo.displayName)
}

export async function scanWorkspaceSpaceRepo(args: {
  repo: Repo
  scannedAt: number
  store: RuntimeStore
  limiters: WorkspaceSpaceScanLimiters
  progress: WorkspaceSpaceScanProgress
  options: WorkspaceSpaceAnalyzeOptions
  readLocalDuDepthOne: (rootPath: string, signal?: AbortSignal) => Promise<string>
}): Promise<WorkspaceSpaceRepoScanResult> {
  const { repo, scannedAt, store, limiters, progress, options } = args
  throwIfWorkspaceSpaceScanAborted(options.signal)
  const routingHostId = getStoredRepoRoutingExecutionHostId(repo)
  const isRemote = routingHostId !== LOCAL_EXECUTION_HOST_ID
  reportProgress(
    progress,
    { currentRepoDisplayName: repo.displayName, currentWorktreeDisplayName: null },
    options.onProgress
  )
  const listed = await listWorktreesForSpaceScan(store, repo, options.signal)
  if (!listed.ok) {
    reportProgress(
      progress,
      { scannedRepoCount: progress.scannedRepoCount + 1 },
      options.onProgress
    )
    return {
      worktrees: [],
      summary: {
        repoId: repo.id,
        executionHostId: getRepoExecutionHostId(repo),
        displayName: repo.displayName,
        path: repo.path,
        isRemote,
        worktreeCount: 0,
        scannedWorktreeCount: 0,
        unavailableWorktreeCount: 1,
        totalSizeBytes: 0,
        reclaimableBytes: 0,
        error: listed.error
      }
    }
  }
  const worktrees = listed.worktrees
    .filter((gitWorktree) => !gitWorktree.prunable)
    .map((gitWorktree) => mergeForSpaceScan(repo, gitWorktree, store))
  reportProgress(
    progress,
    { totalWorktreeCount: progress.totalWorktreeCount + worktrees.length },
    options.onProgress
  )
  const filesystemRoute = resolveFilesystemRouteForHost(routingHostId)
  const rows = await mapWithConcurrency(worktrees, WORKTREE_SCAN_CONCURRENCY, async (worktree) => {
    throwIfWorkspaceSpaceScanAborted(options.signal)
    reportProgress(
      progress,
      {
        currentRepoDisplayName: repo.displayName,
        currentWorktreeDisplayName: worktree.displayName
      },
      options.onProgress
    )
    const row =
      filesystemRoute.kind !== 'local'
        ? createUnavailableWorkspaceSpaceRow(
            repo,
            worktree,
            scannedAt,
            'unavailable',
            filesystemRoute.kind === 'ssh'
              ? `SSH filesystem for "${filesystemRoute.connectionId}" is not connected.`
              : `Host ${filesystemRoute.hostId} is not reachable from this process.`
          )
        : await limiters.localWorktree(async () => {
            // A host paused mid-scan refuses every remaining worktree; don't `du` each one first.
            const paused = heavyWorkersPauseMessage()
            if (paused) {
              return createUnavailableWorkspaceSpaceRow(repo, worktree, scannedAt, 'error', paused)
            }
            let duOutput: string | null = null
            if (platform !== 'win32') {
              try {
                duOutput = await args.readLocalDuDepthOne(worktree.path, options.signal)
              } catch {
                throwIfWorkspaceSpaceScanAborted(options.signal)
              }
            }
            try {
              return await scanLocalWorkspaceSpaceWorktreeViaWorker(
                repo,
                worktree,
                scannedAt,
                duOutput,
                options.signal
              )
            } catch (error) {
              throwIfWorkspaceSpaceScanAborted(options.signal)
              const classified = classifyWorkspaceSpaceError(error)
              return createUnavailableWorkspaceSpaceRow(
                repo,
                worktree,
                scannedAt,
                classified.status,
                classified.message
              )
            }
          })
    reportProgress(
      progress,
      {
        scannedWorktreeCount: progress.scannedWorktreeCount + 1,
        completedMeasurements: [
          {
            worktreeId: row.worktreeId,
            executionHostId: row.executionHostId,
            status: row.status,
            sizeBytes: row.sizeBytes
          }
        ]
      },
      options.onProgress
    )
    return row
  })
  reportProgress(
    progress,
    {
      scannedRepoCount: progress.scannedRepoCount + 1,
      currentRepoDisplayName: repo.displayName,
      currentWorktreeDisplayName: null
    },
    options.onProgress
  )
  const summary = summarizeWorkspaceSpaceRows(rows)
  return {
    worktrees: rows,
    summary: {
      repoId: repo.id,
      executionHostId: getRepoExecutionHostId(repo),
      displayName: repo.displayName,
      path: repo.path,
      isRemote,
      worktreeCount: rows.length,
      ...summary,
      error: null
    }
  }
}
