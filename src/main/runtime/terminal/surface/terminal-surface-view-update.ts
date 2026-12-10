// Non-materialized incremental surface update helper over deferred ProjectedPartition views.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import type { ProjectedPartition } from './projected-layout-partition'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import {
  applyIncrementalSurfaceUpdate,
  type IncrementalSurfaceState
} from './terminal-surface-incremental'
import type { MainTerminalSurfaces } from './terminal-surface-index'
import { verifyTerminalSurfaceIndexResult } from './terminal-surface-oracle'
import type { WorkspaceSurfaceCache } from './terminal-surface-workspaces'
import {
  projectWholePartitionSurfaces,
  type SurfaceRevisionLog
} from './terminal-surface-whole-projection'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'

export type SurfaceViewState = {
  projectedFrom: (LoadedWorkspaceLayoutRead | null)[]
  projectedViews: (ProjectedPartition | null)[]
  projectedHostIds: WorkspaceSessionPartitionId[]
  routes: Map<string, WorkspaceSessionPartitionId | null>
  projectedHomes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  routesStale: boolean
  projectedListingToken: unknown
  projectedTitles: boolean | null
  projectedWorkspaces: Map<string, ProjectedWorkspace>
  projectedPartitionByWorktree: Map<string, number>
  workspaceSurfaces: WorkspaceSurfaceCache | null
  incremental: IncrementalSurfaceState | null
  current: MainTerminalSurfaces | null
  currentJson: string
  revisions: SurfaceRevisionLog | null
}

export function createSurfaceViewState(
  workspaceSurfaces: WorkspaceSurfaceCache | null,
  revisions: SurfaceRevisionLog | null
): SurfaceViewState {
  return {
    projectedFrom: [],
    projectedViews: [],
    projectedHostIds: [],
    routes: new Map(),
    projectedHomes: new Map(),
    routesStale: true,
    projectedListingToken: undefined,
    projectedTitles: null,
    projectedWorkspaces: new Map(),
    projectedPartitionByWorktree: new Map(),
    workspaceSurfaces,
    incremental: null,
    current: null,
    currentJson: '',
    revisions
  }
}

/** Try to resolve surfaces incrementally from deferred partition views; mutates `state` and returns surfaces on hit, else null. */
export function resolveSurfacesFromViews(args: {
  state: SurfaceViewState
  hostIds: readonly WorkspaceSessionPartitionId[]
  views: readonly (ProjectedPartition | null)[]
  listingToken: unknown
  titles: boolean
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}): MainTerminalSurfaces | null {
  const { state: s, hostIds, views, listingToken, titles, homeOf } = args
  if (
    !s.workspaceSurfaces ||
    !s.current ||
    !s.incremental ||
    s.routesStale ||
    listingToken !== s.projectedListingToken ||
    titles !== s.projectedTitles ||
    s.projectedViews.length !== hostIds.length ||
    views.some((view) => view === null) ||
    s.projectedViews.some((view) => view === null)
  ) {
    return null
  }
  if (
    hostIds.length === s.projectedHostIds.length &&
    hostIds.every((id, index) => id === s.projectedHostIds[index]) &&
    views.every((view, index) => view === s.projectedViews[index])
  ) {
    return s.current
  }
  const updated = applyIncrementalSurfaceUpdate({
    hostIds,
    views,
    titles,
    projectedViews: s.projectedViews,
    projectedHostIds: s.projectedHostIds,
    routes: s.routes,
    projectedWorkspaces: s.projectedWorkspaces,
    projectedPartitionByWorktree: s.projectedPartitionByWorktree,
    workspaceSurfaces: s.workspaceSurfaces,
    state: s.incremental,
    current: s.current,
    homeOf
  })
  if (!updated) {
    return null
  }
  s.revisions?.recordIncremental(updated.changedWorktreeIds)
  s.projectedViews = [...views]
  s.projectedFrom = views.map((view) => view?.cachedLoaded() ?? null)
  s.routes = updated.routes ?? s.routes
  s.projectedHomes = s.routes
  s.incremental.shareIndexByKey = updated.shareIndexByKey
  s.incremental.spillIndexByKey = updated.spillIndexByKey
  if (updated.current !== s.current) {
    s.current = updated.current
    s.incremental.assembledFrom = updated.assembledFrom
    s.currentJson = ''
  }
  return s.current
}

export function maybeVerifySurfaceIndexOracle(args: {
  result: MainTerminalSurfaces
  projectedWorkspaces: ReadonlyMap<string, ProjectedWorkspace>
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  hostIds: readonly WorkspaceSessionPartitionId[]
  loaded: (LoadedWorkspaceLayoutRead | null)[] | null
  views: readonly (ProjectedPartition | null)[] | null
  reads: WorkspaceLayoutReads | null
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
  generatedTitlesEnabled: () => boolean
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled()
  ) {
    return
  }
  const oracleLoaded =
    args.loaded ??
    args.views!.map(
      (v, i) => v?.loadedForOracle() ?? args.reads?.readPartition(args.hostIds[i]!) ?? null
    )
  verifyTerminalSurfaceIndexResult(
    args.result,
    args.projectedWorkspaces,
    args.routes,
    args.hostIds,
    oracleLoaded,
    args.homeOf,
    (hosts, parts, routes) =>
      projectWholePartitionSurfaces(hosts, parts, routes, args.generatedTitlesEnabled())
  )
}

/** Refresh a cached projected workspace's desktopView/facts from its latest deferred or materialized partition. */
export function withFreshPartitionBeside(
  found: ProjectedWorkspace | undefined,
  partitionIdx: number,
  projectedViews: readonly (ProjectedPartition | null)[],
  projectedFrom: readonly (LoadedWorkspaceLayoutRead | null)[]
): ProjectedWorkspace | undefined {
  if (!found) {
    return undefined
  }
  const view = projectedViews[partitionIdx]
  if (view) {
    const fresh = view.workspaceReadOf(found.key)
    if (fresh.read) {
      return found.desktopView !== fresh.read.desktopView || found.facts !== fresh.read.facts
        ? { ...found, desktopView: fresh.read.desktopView, facts: fresh.read.facts }
        : found
    }
  }
  const p = projectedFrom[partitionIdx]
  return p && (found.desktopView !== p.desktopView || found.facts !== p.facts)
    ? { ...found, desktopView: p.desktopView, facts: p.facts }
    : found
}

export function tryIncrementalComputedUpdate(args: {
  state: SurfaceViewState
  hostIds: readonly WorkspaceSessionPartitionId[]
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  views: readonly (ProjectedPartition | null)[] | null
  titles: boolean
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}): MainTerminalSurfaces | null {
  const { state: s, hostIds, loaded, views, titles, homeOf } = args
  if (!s.workspaceSurfaces || !s.current || !s.incremental) {
    return null
  }
  const useViews =
    views !== null &&
    s.projectedViews.length === hostIds.length &&
    views.every((view) => view !== null) &&
    s.projectedViews.every((view) => view !== null)
  const updated = applyIncrementalSurfaceUpdate({
    hostIds,
    ...(useViews
      ? { views, projectedViews: s.projectedViews }
      : { loaded, projectedFrom: s.projectedFrom }),
    titles,
    projectedHostIds: s.projectedHostIds,
    routes: s.routes,
    projectedWorkspaces: s.projectedWorkspaces,
    projectedPartitionByWorktree: s.projectedPartitionByWorktree,
    workspaceSurfaces: s.workspaceSurfaces,
    state: s.incremental,
    current: s.current,
    homeOf
  })
  if (!updated) {
    return null
  }
  s.projectedFrom = [...loaded]
  s.projectedViews = views ? [...views] : []
  if (updated.routes) {
    s.routes = updated.routes
  }
  s.projectedHomes = s.routes
  s.incremental.shareIndexByKey = updated.shareIndexByKey
  s.incremental.spillIndexByKey = updated.spillIndexByKey
  if (updated.current !== s.current) {
    s.current = updated.current
    s.incremental.assembledFrom = updated.assembledFrom
    s.currentJson = ''
  }
  s.revisions?.recordIncremental(updated.changedWorktreeIds)
  return s.current
}
