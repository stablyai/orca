import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupMergeEvidence,
  type WorkspaceCleanupReason
} from '#shared/workspace-cleanup/workspace-cleanup'
import type { Worktree } from '#shared/worktree/types'
import { isValidResolvedWorktreeLineageEdge } from '#shared/worktree/lineage/resolved-worktree-lineage'
import { normalizeLocalBranchName } from '../../../runtime/workspaces/catalog/runtime-worktree-selection'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerCreatedWorktree } from '../../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { throwIfWorkspaceCleanupScanAborted } from './workspace-cleanup-scan-primitives'

/** A workspace a worker start created whose worker has been released. */
export type WorkspaceCleanupReleasedWorker = {
  /** The coordinator's branch, when the coordinator's workspace is in the same repo; work landed there is not lost. */
  coordinatorBranch: string | null
}

/** `null` means the worker read failed, `undefined` means no release was found. */
export type WorkspaceCleanupReleasedWorkerLookup = (
  worktree: Worktree,
  repoWorktrees: readonly Worktree[]
) => Promise<WorkspaceCleanupReleasedWorker | null | undefined>

/** Reads only the scoped worktrees' workers at most once per scan, off the main thread; a host that never ran orchestration has none. */
export function createWorkspaceCleanupReleasedWorkerLookup(
  store: RuntimeStore,
  getOrchestrationDb: (() => OrchestrationDb | null) | undefined,
  worktreeIds?: readonly string[],
  signal?: AbortSignal
): WorkspaceCleanupReleasedWorkerLookup {
  let workerCreatedWorktrees: ReturnType<typeof readWorkerCreatedWorktrees> | undefined
  return async (worktree, repoWorktrees) => {
    workerCreatedWorktrees ??= readWorkerCreatedWorktrees(getOrchestrationDb, worktreeIds, signal)
    const workers = await workerCreatedWorktrees
    return workers ? resolveReleasedWorker(worktree, repoWorktrees, workers, store) : null
  }
}

async function readWorkerCreatedWorktrees(
  getOrchestrationDb: (() => OrchestrationDb | null) | undefined,
  worktreeIds?: readonly string[],
  signal?: AbortSignal
): Promise<ReadonlyMap<string, WorkerCreatedWorktree> | null> {
  throwIfWorkspaceCleanupScanAborted(signal)
  try {
    const db = getOrchestrationDb?.()
    return db
      ? await orchestrationReader().read(db, 'workerCreatedWorktrees', { worktreeIds }, signal)
      : new Map()
  } catch (error) {
    throwIfWorkspaceCleanupScanAborted(signal)
    console.warn('Workspace cleanup could not read orchestration workers', error)
    return null
  }
}

function resolveReleasedWorker(
  worktree: Worktree,
  repoWorktrees: readonly Worktree[],
  workerCreatedWorktrees: ReadonlyMap<string, WorkerCreatedWorktree>,
  store: RuntimeStore
): WorkspaceCleanupReleasedWorker | undefined {
  const worker = workerCreatedWorktrees.get(worktree.id)
  // SQLite stamps whole seconds. A workspace made after the worker started reuses the path; it is not the worker's.
  if (
    !worker?.released ||
    worktree.createdAt === undefined ||
    worktree.createdAt >= worker.workerStartedAt + 1000
  ) {
    return undefined
  }
  const lineage = store.getWorktreeLineage(worktree.id)
  const coordinator = lineage
    ? repoWorktrees.find((candidate) =>
        isValidResolvedWorktreeLineageEdge(worktree, candidate, lineage)
      )
    : undefined
  const coordinatorBranch = normalizeLocalBranchName(coordinator?.branch)
  return {
    coordinatorBranch:
      coordinatorBranch && coordinatorBranch !== normalizeLocalBranchName(worktree.branch)
        ? coordinatorBranch
        : null
  }
}

/** A workspace a worker start created, whose worker was released, and whose commits already landed or live on a remote. */
export function getWorkspaceCleanupOrchestrationWorkerReasons(
  releasedWorker: boolean,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  headOnRemote = false
): WorkspaceCleanupReason[] {
  return releasedWorker && (isWorkspaceCleanupHeadLanded(merge) || headOnRemote)
    ? ['orchestration-worker']
    : []
}
