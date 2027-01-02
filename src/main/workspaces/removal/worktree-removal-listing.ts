import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId, splitWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  forgetMissingFolderWorkspace,
  hasMissingFolderWorkspaces,
  listActiveLocalWorkspaceIdsForRepo,
  noteMissingFolderWorkspace,
  noteRepoAwaitingActivityAnswer,
  workspaceActivityVerdict
} from './active-workspace-liveness'
import { unlistedWorktreesNeedProof } from './unlisted-worktree-proof'
import { wasWorkspaceRemovedInOrca } from './workspaces-removed-in-orca'
import { isRecordedCheckout, isUnregisteredRemovalLeftover } from './worktree-removal-leftover'
import { readCheckoutMarkerState } from './worktree-removal-gitdir-identity'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import {
  failedWorktreeRemovals,
  finishedWorktreeRemovals,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordedWorktreeRemovals,
  worktreeCheckoutExists
} from './worktree-removal-table'

/** The removals pending when a listing began to read Git. */
export type PendingWorktreeRemovals = ReadonlyMap<string, WorktreeRemovalRecord>

const NO_PENDING_REMOVALS: PendingWorktreeRemovals = new Map()

async function matchesRecordedMarker(
  worktreePath: string,
  record: Pick<WorktreeRemovalRecord, 'gitdir'>
): Promise<boolean> {
  try {
    const marker = await readCheckoutMarkerState(worktreePath)
    if (record.gitdir !== undefined) {
      return (
        marker.kind === 'absent' || (marker.kind === 'file' && marker.identity === record.gitdir)
      )
    }
    return marker.kind === 'absent'
  } catch {
    return true
  }
}

type MissingFolderMetaReader = {
  getWorktreeMeta?: (worktreeId: string) => Pick<WorktreeMeta, 'archivedCheckout'> | undefined
}

/** Keep unregistered removal leftovers and active missing-folder workspaces visible. */
export async function withUnregisteredRemovalCheckouts(
  repoId: string,
  gitWorktrees: GitWorktreeInfo[],
  context?: { repo?: Repo; store?: MissingFolderMetaReader }
): Promise<GitWorktreeInfo[]> {
  let droppedFailure = false
  const failures = new Map(
    [...failedWorktreeRemovals.values()]
      .filter((record) => record.repoId === repoId)
      .map((record) => [canonicalWorktreePath(record.worktreePath), record] as const)
  )
  // Without this repo's failures every row is unchanged; skip canonicalizing each path.
  if (failures.size > 0) {
    gitWorktrees = await Promise.all(
      gitWorktrees.map(async (row) => {
        const record = failures.get(canonicalWorktreePath(row.path))
        if (!record) {
          return row
        }
        if (isRecordedCheckout(row, record) && (await matchesRecordedMarker(row.path, record))) {
          return { ...row, removalError: record.failure?.message }
        }
        failedWorktreeRemovals.delete(record.worktreeId)
        droppedFailure = true
        return row
      })
    )
  }
  const unlisted = [
    ...new Map([...pendingWorktreeRemovals, ...failedWorktreeRemovals]).values()
  ].filter(
    (record) =>
      record.repoId === repoId &&
      !gitWorktrees.some((worktree) => areWorktreePathsEqual(worktree.path, record.worktreePath))
  )
  const leftovers: GitWorktreeInfo[] = []
  for (const record of unlisted) {
    const failed = failedWorktreeRemovals.get(record.worktreeId) === record
    if (
      record.trashPath
        ? await worktreeCheckoutExists(record.trashPath)
        : (!failed && (await worktreeCheckoutExists(record.worktreePath))) ||
          (failed && (await isUnregisteredRemovalLeftover(record)))
    ) {
      leftovers.push({
        path: record.worktreePath,
        head: record.head,
        branch: record.branch ? `refs/heads/${record.branch}` : '',
        isBare: false,
        isMainWorktree: false,
        ...(record.failure ? { removalError: record.failure.message } : {})
      })
    } else if (failed) {
      failedWorktreeRemovals.delete(record.worktreeId)
      droppedFailure = true
    }
  }
  if (droppedFailure) {
    void persistWorktreeRemovalRecords()
  }
  const withRemovals = leftovers.length === 0 ? gitWorktrees : [...gitWorktrees, ...leftovers]
  const repo = context?.repo
  if (!repo || !unlistedWorktreesNeedProof(repo)) {
    return withRemovals
  }
  return withActiveMissingFolderRows(repo, withRemovals, context?.store)
}

function withActiveMissingFolderRows(
  repo: Repo,
  rows: GitWorktreeInfo[],
  store?: MissingFolderMetaReader
): GitWorktreeInfo[] {
  const isArchived = (worktreeId: string): boolean =>
    Boolean(store?.getWorktreeMeta?.(worktreeId)?.archivedCheckout)
  const trackingMissing = hasMissingFolderWorkspaces()
  let updated: GitWorktreeInfo[] | null = null
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (!row.prunable) {
      if (trackingMissing && !row.folderMissing) {
        forgetMissingFolderWorkspace(composeWorktreeId(repo.id, row.path))
      }
      continue
    }
    const worktreeId = composeWorktreeId(repo.id, row.path)
    if (
      row.removalError ||
      row.uncheckedInWslDistro ||
      wasWorkspaceRemovedInOrca(LOCAL_EXECUTION_HOST_ID, worktreeId) ||
      pendingWorktreeRemovals.has(worktreeId) ||
      isArchived(worktreeId)
    ) {
      forgetMissingFolderWorkspace(worktreeId)
      continue
    }
    const verdict = workspaceActivityVerdict(worktreeId)
    if (verdict === 'yes') {
      noteMissingFolderWorkspace(worktreeId)
      updated ??= [...rows]
      updated[i] = { ...row, folderMissing: true }
    } else if (verdict === 'unknown') {
      noteRepoAwaitingActivityAnswer(repo.id)
    } else {
      forgetMissingFolderWorkspace(worktreeId)
    }
  }
  const baseRows = updated ?? rows
  const activeIds = listActiveLocalWorkspaceIdsForRepo(repo.id)
  if (activeIds.length === 0) {
    return baseRows
  }
  const exactPaths = new Set<string>()
  for (let i = 0; i < baseRows.length; i += 1) {
    exactPaths.add(baseRows[i].path)
  }
  const extra: GitWorktreeInfo[] = []
  for (const worktreeId of activeIds) {
    const parsed = splitWorktreeId(worktreeId)
    if (
      parsed?.repoId !== repo.id ||
      exactPaths.has(parsed.worktreePath) ||
      areWorktreePathsEqual(parsed.worktreePath, repo.path) ||
      wasWorkspaceRemovedInOrca(LOCAL_EXECUTION_HOST_ID, worktreeId) ||
      pendingWorktreeRemovals.has(worktreeId) ||
      isArchived(worktreeId) ||
      baseRows.some((row) => areWorktreePathsEqual(row.path, parsed.worktreePath)) ||
      extra.some((row) => areWorktreePathsEqual(row.path, parsed.worktreePath))
    ) {
      continue
    }
    noteMissingFolderWorkspace(worktreeId)
    extra.push({
      path: parsed.worktreePath,
      head: '',
      branch: '',
      isBare: false,
      isMainWorktree: false,
      folderMissing: true
    })
  }
  return extra.length === 0 ? baseRows : [...baseRows, ...extra]
}

/** Capture before reading Git so completed deletes cannot reappear from stale rows. */
export function snapshotPendingWorktreeRemovals(): PendingWorktreeRemovals {
  return pendingWorktreeRemovals.size === 0 ? NO_PENDING_REMOVALS : new Map(pendingWorktreeRemovals)
}

/** Older clients cannot read removing markers; omit pending rows they already dropped on acceptance. */
export function projectPendingWorktreeRemovals<
  T extends {
    hostId?: ExecutionHostId
    removing?: true
    removalRecorded?: true
    removalError?: string
  }
>(
  rows: T[],
  idOf: (row: T) => string,
  clientReadsMarker: boolean,
  pendingAtScan: PendingWorktreeRemovals
): T[] {
  if (
    pendingWorktreeRemovals.size === 0 &&
    pendingAtScan.size === 0 &&
    failedWorktreeRemovals.size === 0
  ) {
    return rows
  }
  const projected: T[] = []
  for (const row of rows) {
    const id = idOf(row)
    const local = row.hostId === undefined || row.hostId === LOCAL_EXECUTION_HOST_ID
    const pending = local ? pendingWorktreeRemovals.get(id) : undefined
    if (pending && recordedWorktreeRemovals.has(pending)) {
      if (clientReadsMarker) {
        projected.push({ ...row, removing: true, removalRecorded: true })
      }
      continue
    }
    const failed = local ? failedWorktreeRemovals.get(id) : undefined
    if (failed) {
      projected.push({
        ...row,
        removing: undefined,
        removalRecorded: undefined,
        removalError: failed.failure?.message
      })
      continue
    }
    const scanned = local ? pendingAtScan.get(id) : undefined
    // Git was read before deletion finished; do not resurrect the stale row as a failed delete.
    if (!scanned || !finishedWorktreeRemovals.has(scanned)) {
      projected.push(row)
    }
  }
  return projected
}

export type WorktreeRemovalWitnessScan = {
  removals?: PendingWorktreeRemovals
  projectedRemovals?: PendingWorktreeRemovals
}

/** Reuse repo-local witnesses across metadata joins; replace them only when reservations change. */
export function projectCachedWorktreeRemovals<T extends { hostId?: ExecutionHostId }>(
  repoId: string,
  scan: WorktreeRemovalWitnessScan,
  rows: T[],
  idOf: (row: T) => string
): T[] {
  const current = pendingWorktreeRemovals.snapshotForRepo(repoId)
  if (scan.projectedRemovals !== current) {
    if (current.size > 0) {
      scan.removals = new Map([...(scan.removals ?? []), ...current])
    }
    scan.projectedRemovals = current
  }
  return projectPendingWorktreeRemovals(rows, idOf, true, scan.removals ?? current)
}
