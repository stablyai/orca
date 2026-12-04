import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { savedWorkspaceCatalog } from '../../../persistence/profile-save-domains'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'

export type TerminalSurfaceIndexDeps = {
  /** Main's one layout projection, which the layout stream publishes from. */
  reads: () => WorkspaceLayoutReads | null
  /** Every session partition the Store holds. */
  hostIds: () => readonly ExecutionHostId[]
  /** The partition that owns a workspace key; null when none does. */
  homeHostId: (key: string) => ExecutionHostId | null
  savedSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null
  cacheOwner?: () => Parameters<typeof loadChatTabLayout>[3]
  onStateWritten?: (listener: (domains?: readonly string[]) => void) => (() => void) | undefined
  routeListingToken?: () => unknown
  generatedTitlesEnabled: () => boolean
  /** A layout operation ended, so main's surfaces may have changed. */
  onChanged: () => void
}

/** Subscribes to layout commits and workspace catalog writes; returns stop callback and state-watcher flag. */
export function startSurfaceWatchers(
  deps: TerminalSurfaceIndexDeps,
  onCatalogChanged: () => void
): { stop: (() => void) | null; hasStateWatcher: boolean } {
  const stopCommits = deps.reads()?.onLayoutOperationCommitted(() => deps.onChanged()) ?? null
  const stopState =
    deps.onStateWritten?.((domains) => {
      if (savedWorkspaceCatalog(domains)) {
        onCatalogChanged()
      }
    }) ?? null
  return {
    hasStateWatcher: stopState !== null,
    stop:
      stopCommits || stopState
        ? () => {
            stopCommits?.()
            stopState?.()
          }
        : null
  }
}

/** Resolves a workspace's home host id, returning null if the router cannot place it. */
export function resolveHomeHost(
  homeHostId: (key: string) => ExecutionHostId | null,
  key: string
): ExecutionHostId | null {
  try {
    return homeHostId(key)
  } catch {
    // A workspace the router cannot place is not guessed: no partition answers for it.
    return null
  }
}

/** Resolves each workspace key present across loaded partitions to its home host id. */
export function buildPartitionRoutes(
  loaded: readonly ({ layout: { workspaces: Record<string, unknown> } } | null)[],
  homeOf: (key: string) => ExecutionHostId | null
): Map<string, ExecutionHostId | null> {
  const routes = new Map<string, ExecutionHostId | null>()
  for (const partition of loaded) {
    if (!partition) {
      continue
    }
    for (const key of Object.keys(partition.layout.workspaces)) {
      routes.set(key, homeOf(key))
    }
  }
  return routes
}

/** Stable JSON fingerprint of non-incremental surfaces so no-op writes keep object identity. */
export function serializeWholeSurfaces(next: {
  worktreeIds: ReadonlySet<string>
  tabs: readonly unknown[]
  leaves: readonly unknown[]
  paneFacts: ReadonlyMap<string, unknown>
}): string {
  return JSON.stringify([[...next.worktreeIds], next.tabs, next.leaves, [...next.paneFacts]])
}

/** True when any affected worktree's route, host list, or listing token changed since the last projection. */
export function worktreeRoutingChanged(args: {
  worktreeIds: Iterable<string>
  hostIds: readonly ExecutionHostId[]
  projectedHostIds: readonly ExecutionHostId[]
  listingToken: unknown
  projectedListingToken: unknown
  routes: ReadonlyMap<string, ExecutionHostId | null>
  homeOf: (key: string) => ExecutionHostId | null
}): boolean {
  const {
    worktreeIds,
    hostIds,
    projectedHostIds,
    listingToken,
    projectedListingToken,
    routes,
    homeOf
  } = args
  if (
    hostIds.length !== projectedHostIds.length ||
    hostIds.some((hostId, index) => hostId !== projectedHostIds[index]) ||
    listingToken !== projectedListingToken
  ) {
    return true
  }
  let checkedAny = false
  for (const worktreeId of worktreeIds) {
    checkedAny = true
    const wsKey = worktreeWorkspaceKey(worktreeId)
    const hasRaw = routes.has(worktreeId)
    const hasKey = wsKey !== worktreeId && routes.has(wsKey)
    if (!hasRaw && !hasKey) {
      return true
    }
    if (hasRaw && homeOf(worktreeId) !== routes.get(worktreeId)) {
      return true
    }
    if (hasKey && homeOf(wsKey) !== routes.get(wsKey)) {
      return true
    }
  }
  return !checkedAny
}
