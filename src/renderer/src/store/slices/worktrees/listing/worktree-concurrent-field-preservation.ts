import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { branchName } from '@/lib/source-control/branches/branch-name'
import {
  hasPendingDisplayNamePersistence,
  hasPendingManualOrderPersistence,
  isDisplayNamePersistencePending,
  isManualOrderPersistencePending
} from '../metadata/worktree-meta-persist'

function indexHostWorktreesById(
  worktrees: readonly Worktree[],
  matchesRefreshHost: (worktree: Worktree) => boolean
): Map<string, Worktree> {
  const byId = new Map<string, Worktree>()
  for (const worktree of worktrees) {
    if (matchesRefreshHost(worktree)) {
      byId.set(worktree.id, worktree)
    }
  }
  return byId
}

function withLatestDisplayName<T extends Worktree>(worktree: T, latest: Worktree): T {
  return {
    ...worktree,
    displayName: latest.displayName,
    displayNameMode: latest.displayNameMode
  }
}

export function preserveConcurrentCardEdits<T extends Worktree>(
  incoming: T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean
): T[] {
  if (!requestStarted || !current) {
    return incoming
  }
  const sameSnapshot = requestStarted === current
  if (sameSnapshot && !hasPendingManualOrderPersistence()) {
    return incoming
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById = sameSnapshot
    ? startedById
    : indexHostWorktreesById(current, matchesRefreshHost)
  let next: T[] | null = null
  for (let index = 0; index < incoming.length; index++) {
    const worktree = incoming[index]
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest) {
      continue
    }
    if (
      latest.instanceId === worktree.instanceId &&
      latest.createdAt === worktree.createdAt &&
      latest.identity?.key === worktree.identity?.key &&
      (parseExecutionHostId(worktree.hostId)?.kind !== 'ssh' ||
        latest.hostId === worktree.hostId) &&
      (latest.workspaceStatusRevision ?? 0) > (worktree.workspaceStatusRevision ?? 0)
    ) {
      next ??= [...incoming]
      next[index] = {
        ...worktree,
        workspaceStatus: latest.workspaceStatus,
        workspaceStatusRevision: latest.workspaceStatusRevision,
        workspaceStatusMoveId: latest.workspaceStatusMoveId
      }
    }
    if (worktree.manualOrder === latest.manualOrder) {
      continue
    }
    if (
      started.manualOrder === latest.manualOrder &&
      !isManualOrderPersistencePending(worktree.id, latest.hostId ?? LOCAL_EXECUTION_HOST_ID)
    ) {
      continue
    }
    // Why: a refresh response may predate a completed drag or an in-flight batch rank write; the renderer's optimistic rank is newer.
    next ??= [...incoming]
    next[index] = { ...next[index], manualOrder: latest.manualOrder }
  }
  return next ?? incoming
}

export function preserveConcurrentDisplayName<T extends Worktree>(
  incoming: T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean
): T[] {
  if (!requestStarted || !current) {
    return incoming
  }
  const sameSnapshot = requestStarted === current
  if (
    sameSnapshot &&
    !hasPendingDisplayNamePersistence() &&
    incoming.every((w) => w.displayNameMode !== undefined)
  ) {
    return incoming
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById = sameSnapshot
    ? startedById
    : indexHostWorktreesById(current, matchesRefreshHost)
  let next: T[] | null = null
  for (let index = 0; index < incoming.length; index++) {
    const worktree = incoming[index]
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest) {
      continue
    }
    if (isDisplayNamePersistencePending(worktree.id, latest.hostId)) {
      next ??= [...incoming]
      next[index] = withLatestDisplayName(worktree, latest)
      continue
    }
    const latestChanged =
      latest.displayName !== started.displayName ||
      latest.displayNameMode !== started.displayNameMode
    if (worktree.displayNameMode === undefined) {
      const latestDisplayNameIsPinned =
        latest.displayNameMode === 'fixed' ||
        (latest.displayNameMode === undefined && latest.cliProvenance?.kind === 'created-by-cli')
      if (latestDisplayNameIsPinned) {
        const incomingBranchShort = branchName(worktree.branch)
        // Old hosts re-derive automatic labels from branch (or path basename when detached);
        // any other label in their response is explicit meta a peer wrote there.
        const incomingLooksAutomatic =
          worktree.displayName === incomingBranchShort ||
          (incomingBranchShort === '' &&
            worktree.displayName === (worktree.path.split(/[\\/]/).pop() ?? ''))
        if (incomingLooksAutomatic) {
          // Older hosts omit provenance; never let their re-derived label replace a pinned one.
          next ??= [...incoming]
          next[index] = withLatestDisplayName(worktree, latest)
          continue
        }
      }
    }
    // The label is the stable stale-response marker; mode may be absent on an
    // older host or newly projected by a newer one.
    if (!latestChanged || worktree.displayName !== started.displayName) {
      continue
    }
    next ??= [...incoming]
    next[index] = withLatestDisplayName(worktree, latest)
  }
  return next ?? incoming
}
