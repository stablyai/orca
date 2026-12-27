import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoMainWorktreeId,
  isFolderWorkspaceInstanceId,
  namesSameLocalWorktreePath,
  rewriteWorktreeIdPath,
  splitWorktreeId
} from '../../../../shared/worktree/id'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'

// `kind` and the folder-upgrade root decide the main id's spelling.
type LocalAliasRepo = Pick<
  Repo,
  'id' | 'path' | 'kind' | 'folderUpgradeGitRootPath' | 'executionHostId' | 'connectionId'
>

function isLocalOrUnclaimedHost(hostId: WorkspaceSessionPartitionId | null): boolean {
  return hostId === null || hostId === LOCAL_EXECUTION_HOST_ID
}

/** Pick the one local snapshot key matching `worktreeId` (exact first, then canonical identity),
 *  returning `null` when an existing exact snapshot is explicitly owned by another execution host. */
export function resolveLocalStructuredSessionSnapshotDestination(
  snapshots: Pick<MobileSessionSnapshotsByWorktree, 'has' | 'worktreeIdsForIdentity'>,
  tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null,
  worktreeId: string,
  getLocalRepo?: (repoId: string) => LocalAliasRepo | undefined
): string | null {
  if (snapshots.has(worktreeId)) {
    return isLocalOrUnclaimedHost(tryGetHostId(worktreeId)) ? worktreeId : null
  }
  const candidates = [...snapshots.worktreeIdsForIdentity(worktreeId)].filter(
    (candidate) =>
      isLocalOrUnclaimedHost(tryGetHostId(candidate)) &&
      namesSameLocalWorktreePath(candidate, worktreeId, process.platform)
  )
  if (candidates.length === 1) {
    return candidates[0]!
  }
  if (candidates.length === 0) {
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed ? getLocalRepo?.(parsed.repoId) : undefined
    if (repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      const canonical = isFolderWorkspaceInstanceId(worktreeId)
        ? rewriteWorktreeIdPath(worktreeId, () => repo.path)
        : getRepoMainWorktreeId(repo)
      if (
        canonical !== worktreeId &&
        namesSameLocalWorktreePath(canonical, worktreeId, process.platform) &&
        isLocalOrUnclaimedHost(tryGetHostId(canonical))
      ) {
        return canonical
      }
    }
  }
  return isLocalOrUnclaimedHost(tryGetHostId(worktreeId)) ? worktreeId : null
}

/** Pick the one local snapshot key matching `worktreeId` (exact first, then canonical identity) so
 *  local structured chat tabs stay unified with renderer terminal snapshots across Unicode/path aliases. */
export function resolveLocalStructuredSessionSnapshotKey(
  snapshots: Pick<MobileSessionSnapshotsByWorktree, 'has' | 'worktreeIdsForIdentity'>,
  tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null,
  worktreeId: string,
  getLocalRepo?: (repoId: string) => LocalAliasRepo | undefined
): string {
  if (snapshots.has(worktreeId)) {
    return worktreeId
  }
  return (
    resolveLocalStructuredSessionSnapshotDestination(
      snapshots,
      tryGetHostId,
      worktreeId,
      getLocalRepo
    ) ?? worktreeId
  )
}

export function resolveRuntimeLocalStructuredSessionSnapshotDestination(
  snapshots: Pick<MobileSessionSnapshotsByWorktree, 'has' | 'worktreeIdsForIdentity'>,
  workspaceSessions: { tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null },
  store:
    | {
        getRepo: (
          repoId: string
        ) =>
          | Pick<
              Repo,
              | 'id'
              | 'path'
              | 'kind'
              | 'folderUpgradeGitRootPath'
              | 'executionHostId'
              | 'connectionId'
            >
          | undefined
        getRepoForHost?: (
          repoId: string,
          hostId: ExecutionHostId
        ) =>
          | Pick<
              Repo,
              | 'id'
              | 'path'
              | 'kind'
              | 'folderUpgradeGitRootPath'
              | 'executionHostId'
              | 'connectionId'
            >
          | undefined
      }
    | null
    | undefined,
  worktreeId: string
): string | null {
  return resolveLocalStructuredSessionSnapshotDestination(
    snapshots,
    (id) => workspaceSessions.tryGetHostId(id),
    worktreeId,
    (repoId) =>
      store?.getRepoForHost
        ? store.getRepoForHost(repoId, LOCAL_EXECUTION_HOST_ID)
        : store?.getRepo(repoId)
  )
}

/** Deliver canonical replacements before retiring absorbed aliases so clients never drop live tabs. */
export function emitAbsorbedAliasReplacements(
  absorbedAliases: ReadonlyMap<string, readonly string[]>,
  changedWorktrees: Set<string>,
  deps: {
    getSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
    hasInterestedListeners: (worktreeId: string) => boolean
    hasSnapshot: (worktreeId: string) => boolean
    cancelScheduled: (worktreeId: string) => void
    createDelivery: () => (snapshot: RuntimeMobileSessionTabsSnapshot) => Promise<boolean>
    notifyRemoved: (worktreeId: string) => void
  }
): void {
  let deliver: ((snapshot: RuntimeMobileSessionTabsSnapshot) => Promise<boolean>) | null = null
  for (const [worktreeId, absorbedWorktreeIds] of absorbedAliases) {
    changedWorktrees.delete(worktreeId)
    if (absorbedWorktreeIds.length === 0) {
      continue
    }
    const emitRemovals = (): void => {
      for (const aliasId of absorbedWorktreeIds) {
        if (!deps.hasSnapshot(aliasId)) {
          deps.notifyRemoved(aliasId)
        }
      }
    }
    const deliverThenRetire = (
      snapshot: RuntimeMobileSessionTabsSnapshot,
      retriesRemaining: number
    ): void => {
      deps.cancelScheduled(worktreeId)
      if (!deps.hasInterestedListeners(worktreeId)) {
        emitRemovals()
        return
      }
      const send = (deliver ??= deps.createDelivery())
      void send(snapshot).then((delivered) => {
        if (!delivered) {
          const latest = deps.getSnapshot(worktreeId)
          if (latest && retriesRemaining > 0 && deps.hasInterestedListeners(worktreeId)) {
            deliverThenRetire(latest, retriesRemaining - 1)
            return
          }
          // Skip premature alias retirement if canonical delivery was superseded repeatedly; the next sync owns it.
          if (latest && deps.hasInterestedListeners(worktreeId)) {
            return
          }
        }
        emitRemovals()
      })
    }
    const canonical = deps.getSnapshot(worktreeId)
    if (!canonical) {
      emitRemovals()
      continue
    }
    deliverThenRetire(canonical, 4)
  }
}

/** Fan out only changed worktrees that have at least one interested listener in one shared sender pass. */
export function emitMobileSessionTabSnapshotsForWorktrees<Subscription, Result>(
  worktreeIds: Iterable<string>,
  host: {
    hasListeners: () => boolean
    selectListeners: (worktreeId: string) => Subscription[]
    getSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
    toResult: (snapshot: RuntimeMobileSessionTabsSnapshot) => Result
    nextSequence: () => number
    createDelivery: () => (
      result: Result,
      sequence: number,
      navigation: undefined,
      candidates: readonly Subscription[],
      delivery?: 'reconciliation'
    ) => unknown
  },
  delivery?: 'reconciliation',
  filterListener?: (subscription: Subscription) => boolean
): void {
  if (!host.hasListeners()) {
    return
  }
  let deliver: ReturnType<typeof host.createDelivery> | null = null
  for (const worktreeId of worktreeIds) {
    const selected = host.selectListeners(worktreeId)
    const listeners = filterListener ? selected.filter(filterListener) : selected
    if (listeners.length === 0) {
      continue
    }
    const snapshot = host.getSnapshot(worktreeId)
    if (snapshot) {
      ;(deliver ??= host.createDelivery())(
        host.toResult(snapshot),
        host.nextSequence(),
        undefined,
        listeners,
        delivery
      )
    }
  }
}

/** Fold startup-restored headless chat snapshots saved under an equivalent path spelling into the
 *  renderer's canonical snapshot when the renderer publishes that workspace, never touching other
 *  renderer-published spellings or other execution hosts. */
export function absorbHeadlessStructuredAliasSnapshots(args: {
  snapshots: MobileSessionSnapshotsByWorktree
  frameWorktree: string
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  incomingWorktreeIds: ReadonlySet<string> | null
  unchangedWorktreeIds: ReadonlySet<string> | null
  hasAcceptedRendererSnapshot: (worktreeId: string) => boolean
  tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null
}): {
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  absorbedWorktreeIds: string[]
} {
  const { snapshots, frameWorktree, existing } = args
  const identities = snapshots.worktreeIdsForIdentity(frameWorktree)
  if (identities.size <= (existing ? 1 : 0)) {
    return { existing, absorbedWorktreeIds: [] }
  }
  const frameHostId = args.tryGetHostId(frameWorktree)
  if (frameHostId !== null && frameHostId !== LOCAL_EXECUTION_HOST_ID) {
    return { existing, absorbedWorktreeIds: [] }
  }
  let merged = existing
  const absorbedWorktreeIds: string[] = []
  for (const aliasId of identities) {
    if (
      aliasId === frameWorktree ||
      !namesSameLocalWorktreePath(aliasId, frameWorktree, process.platform) ||
      args.incomingWorktreeIds?.has(aliasId) ||
      args.unchangedWorktreeIds?.has(aliasId) ||
      args.hasAcceptedRendererSnapshot(aliasId)
    ) {
      continue
    }
    const aliasSnapshot = snapshots.get(aliasId)
    if (
      !aliasSnapshot ||
      (!isHeadlessBuiltPublication(aliasSnapshot.publicationEpoch) &&
        !aliasSnapshot.publicationEpoch.startsWith('structured:'))
    ) {
      continue
    }
    const aliasHostId = args.tryGetHostId(aliasId)
    if (aliasHostId !== null && aliasHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const aliasChatTabs = aliasSnapshot.tabs.filter(
      (tab): tab is RuntimeMobileSessionAgentTab => tab.type === 'agent-session'
    )
    if (aliasChatTabs.length === 0 || aliasChatTabs.length !== aliasSnapshot.tabs.length) {
      continue
    }
    absorbedWorktreeIds.push(aliasId)
    if (!merged) {
      merged = { ...aliasSnapshot, worktree: frameWorktree }
      continue
    }
    const existingIds = new Set(merged.tabs.map((tab) => tab.id))
    const existingSessionIds = new Set(
      merged.tabs.flatMap((tab) => (tab.type === 'agent-session' ? [tab.sessionId] : []))
    )
    const additions = aliasChatTabs.filter(
      (tab) => !existingIds.has(tab.id) && !existingSessionIds.has(tab.sessionId)
    )
    if (additions.length === 0) {
      continue
    }
    merged = {
      ...merged,
      snapshotVersion: Math.max(merged.snapshotVersion, aliasSnapshot.snapshotVersion),
      tabs: [...merged.tabs, ...additions]
    }
  }
  return { existing: merged, absorbedWorktreeIds }
}
