import type { Worktree } from '../../../../../../shared/worktree/types'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { isDisplayNamePersistencePending } from '../metadata/worktree-meta-persist'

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

export function preserveConcurrentManualOrder<T extends Worktree>(
  incoming: readonly T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean
): T[] {
  if (!requestStarted || !current || requestStarted === current) {
    return [...incoming]
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById = indexHostWorktreesById(current, matchesRefreshHost)
  return incoming.map((worktree) => {
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest || started.manualOrder === latest.manualOrder) {
      return worktree
    }
    // Why: a refresh response may predate a completed drag; the renderer's optimistic rank is newer.
    return { ...worktree, manualOrder: latest.manualOrder }
  })
}

export function preserveConcurrentDisplayName<T extends Worktree>(
  incoming: readonly T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  matchesRefreshHost: (worktree: Worktree) => boolean,
  identityRenames: readonly { oldWorktreeId: string; newWorktreeId: string }[] = [],
  isPersistencePending: typeof isDisplayNamePersistencePending = isDisplayNamePersistencePending
): T[] {
  if (!requestStarted || !current) {
    return [...incoming]
  }
  const startedById = indexHostWorktreesById(requestStarted, matchesRefreshHost)
  const currentById =
    requestStarted === current ? startedById : indexHostWorktreesById(current, matchesRefreshHost)
  const oldIdByNewId = new Map(
    identityRenames.map((rename) => [rename.newWorktreeId, rename.oldWorktreeId])
  )
  return incoming.map((worktree) => {
    const started = startedById.get(worktree.id)
    const latest = currentById.get(worktree.id)
    if (!started || !latest) {
      return worktree
    }
    const oldIdentityId = oldIdByNewId.get(worktree.id)
    if (
      isPersistencePending(worktree.id, latest.hostId) ||
      (oldIdentityId !== undefined && isPersistencePending(oldIdentityId, latest.hostId))
    ) {
      return {
        ...worktree,
        displayName: latest.displayName,
        ...(latest.displayNameMode !== undefined
          ? { displayNameMode: latest.displayNameMode }
          : { displayNameMode: undefined })
      }
    }
    const latestChanged =
      latest.displayName !== started.displayName ||
      latest.displayNameMode !== started.displayNameMode
    // The label is the stable stale-response marker; mode may be absent on an
    // older host or newly projected by a newer one.
    const incomingIsStale = worktree.displayName === started.displayName
    const latestDisplayNameIsPinned =
      latest.displayNameMode === 'fixed' ||
      (latest.displayNameMode === undefined && latest.cliProvenance?.kind === 'created-by-cli')
    const incomingBranchShort = branchName(worktree.branch)
    // Old hosts re-derive automatic labels from branch (or path basename when detached);
    // any other label in their response is explicit meta a peer wrote there.
    const incomingLooksAutomatic =
      worktree.displayName === incomingBranchShort ||
      (incomingBranchShort === '' &&
        worktree.displayName === (worktree.path.split(/[\\/]/).pop() ?? ''))
    if (
      worktree.displayNameMode === undefined &&
      latestDisplayNameIsPinned &&
      incomingLooksAutomatic
    ) {
      // Older hosts omit provenance; never let their re-derived label replace a pinned one.
      return {
        ...worktree,
        displayName: latest.displayName,
        ...(latest.displayNameMode !== undefined
          ? { displayNameMode: latest.displayNameMode }
          : { displayNameMode: undefined })
      }
    }
    if (!latestChanged || !incomingIsStale) {
      return worktree
    }
    return {
      ...worktree,
      displayName: latest.displayName,
      ...(latest.displayNameMode !== undefined
        ? { displayNameMode: latest.displayNameMode }
        : { displayNameMode: undefined })
    }
  })
}
