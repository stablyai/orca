// Scoped route invalidation and route-change resolution for TerminalSurfaceIndex.

import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { diffTwinRouteListingTokens } from '../../workspaces/session-hosts/twin-repo-session-host'
import {
  addStaleRouteKeys,
  buildPartitionRoutes,
  diffChangedRoutes
} from './terminal-surface-routing'
import { sameRoutes } from './terminal-surface-workspaces'

export function invalidateScopedSurfaceRoutes(args: {
  worktreeIds: Iterable<string> | undefined
  hasCurrent: boolean
  hasStateWatcher: boolean
  staleRouteKeys: Set<string> | 'all'
  hostIds: readonly WorkspaceSessionPartitionId[]
  projectedHostIds: readonly WorkspaceSessionPartitionId[]
  listingToken: unknown
  projectedListingToken: unknown
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}): { staleRouteKeys: Set<string> | 'all'; changed: boolean } {
  const {
    worktreeIds,
    hasCurrent,
    hasStateWatcher,
    hostIds,
    projectedHostIds,
    listingToken,
    projectedListingToken,
    routes,
    homeOf
  } = args
  let staleRouteKeys = args.staleRouteKeys
  if (!hasCurrent || !hasStateWatcher || !worktreeIds || routes.size === 0) {
    return { staleRouteKeys: 'all', changed: true }
  }
  if (staleRouteKeys === 'all') {
    return { staleRouteKeys: 'all', changed: true }
  }
  if (
    hostIds.length !== projectedHostIds.length ||
    hostIds.some((hostId, index) => hostId !== projectedHostIds[index])
  ) {
    return { staleRouteKeys: 'all', changed: true }
  }
  if (listingToken !== projectedListingToken) {
    const twinDiff = diffTwinRouteListingTokens(projectedListingToken, listingToken)
    staleRouteKeys = twinDiff ? addStaleRouteKeys(staleRouteKeys, twinDiff) : 'all'
    if (staleRouteKeys === 'all') {
      return { staleRouteKeys: 'all', changed: true }
    }
  }
  let checkedAny = false
  let changed = false
  for (const worktreeId of worktreeIds) {
    checkedAny = true
    const wsKey = worktreeWorkspaceKey(worktreeId)
    const hasRaw = routes.has(worktreeId)
    const hasKey = wsKey !== worktreeId && routes.has(wsKey)
    if (!hasRaw && !hasKey) {
      staleRouteKeys = addStaleRouteKeys(staleRouteKeys, [worktreeId])
      if (staleRouteKeys === 'all') {
        return { staleRouteKeys: 'all', changed: true }
      }
      continue
    }
    if (
      (hasRaw && homeOf(worktreeId) !== routes.get(worktreeId)) ||
      (hasKey && homeOf(wsKey) !== routes.get(wsKey))
    ) {
      staleRouteKeys = addStaleRouteKeys(staleRouteKeys, [worktreeId])
      if (staleRouteKeys === 'all') {
        return { staleRouteKeys: 'all', changed: true }
      }
      changed = true
    }
  }
  if (!checkedAny) {
    return { staleRouteKeys: 'all', changed: true }
  }
  return { staleRouteKeys, changed }
}

export function resolveStaleSurfaceRoutes(args: {
  staleRouteKeys: Set<string> | 'all'
  listingToken: unknown
  projectedListingToken: unknown
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  samePartitions: boolean
  canIncrementalDiff: boolean
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  projectedHomes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}): {
  staleRouteKeys: Set<string> | 'all'
  projectedListingToken: unknown
  rebuiltRoutes: Map<string, WorkspaceSessionPartitionId | null> | null
  routeChangedKeys: Set<string> | null
  routesUnchanged: boolean
} {
  const {
    listingToken,
    projectedListingToken,
    loaded,
    samePartitions,
    canIncrementalDiff,
    routes,
    projectedHomes,
    homeOf
  } = args
  let staleRouteKeys = args.staleRouteKeys
  if (listingToken !== projectedListingToken) {
    const twinDiff =
      staleRouteKeys === 'all'
        ? null
        : diffTwinRouteListingTokens(projectedListingToken, listingToken)
    staleRouteKeys = twinDiff ? addStaleRouteKeys(staleRouteKeys, twinDiff) : 'all'
  }
  if (staleRouteKeys === 'all') {
    recordLayoutFallback('surface_index.routes_rebuild')
    const rebuiltRoutes = buildPartitionRoutes(loaded, homeOf)
    const routesUnchanged = sameRoutes(rebuiltRoutes, projectedHomes)
    const routeChangedKeys =
      !routesUnchanged && canIncrementalDiff
        ? diffChangedRoutes(projectedHomes, rebuiltRoutes, samePartitions)
        : null
    return {
      staleRouteKeys: new Set(),
      projectedListingToken: listingToken,
      rebuiltRoutes,
      routeChangedKeys,
      routesUnchanged
    }
  }
  if (staleRouteKeys.size > 0) {
    const changed = new Set<string>()
    for (const key of staleRouteKeys) {
      if (routes.has(key) && homeOf(key) !== routes.get(key)) {
        changed.add(key)
      }
    }
    staleRouteKeys.clear()
    return {
      staleRouteKeys,
      projectedListingToken: listingToken,
      rebuiltRoutes: null,
      routeChangedKeys: changed.size > 0 ? changed : null,
      routesUnchanged: changed.size === 0
    }
  }
  return {
    staleRouteKeys,
    projectedListingToken: listingToken,
    rebuiltRoutes: null,
    routeChangedKeys: null,
    routesUnchanged: true
  }
}
