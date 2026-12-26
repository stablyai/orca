// Refresh one host's ProjectedPartition or unwatched overlaid read from the single saved-partition cache + thin runtime overlay.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  ProjectedPartition,
  runtimeLayoutLoadContext,
  verifyOverlaidPartition,
  type PreviousOverlayDelta,
  type ProjectedLayout,
  type ProjectionStore
} from './projected-layout-partition'
import { readSavedPartition } from './saved-partition-layout-cache'
import { partialLoadDeltaBetween, type PartitionLoad } from './workspace-layout-partition-reload'
import { createPartitionOverlay } from './workspace-layout-runtime-overlay'

export type UnwatchedOverlayEntry = {
  session: WorkspaceSessionState
  baseLoad: PartitionLoad
  bindingVersion: number | undefined
  held: PartitionHeldLayout | undefined
  loaded: LoadedWorkspaceLayoutRead
}

const sameStringArray = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index])

/** Read an unwatched host partition via the single saved-partition cache + memoized thin runtime overlay. */
export function readUnwatchedOverlaidPartition(
  hostId: WorkspaceSessionPartitionId,
  store: ProjectionStore | null,
  unwatchedOverlays: Map<WorkspaceSessionPartitionId, UnwatchedOverlayEntry>
): LoadedWorkspaceLayoutRead | null {
  const session = store?.getWorkspaceSession?.(hostId)
  if (!session) {
    return null
  }
  const bindingVersion = store?.getPtyBindingGenerationVersion?.(hostId)
  if (bindingVersion === undefined) {
    recordLayoutFallback('projection.unwatched_whole_load')
    return loadWorkspaceLayoutWithoutReport(
      hostId,
      session,
      runtimeLayoutLoadContext(store, hostId)
    )
  }
  const base = readSavedPartition(hostId, session, store)
  const held = store?.getHeldLayouts?.(hostId)
  const cached = unwatchedOverlays.get(hostId)
  const loaded =
    cached &&
    cached.session === session &&
    cached.baseLoad === base.load &&
    cached.bindingVersion === bindingVersion &&
    cached.held === held
      ? cached.loaded
      : createPartitionOverlay(hostId, session, base.load, store).materializeLoaded()
  unwatchedOverlays.set(hostId, { session, baseLoad: base.load, bindingVersion, held, loaded })
  verifyOverlaidPartition({
    hostId,
    session,
    store,
    reloaded: () => loaded,
    published: null,
    written: new Set()
  })
  return loaded
}

/** Refresh one watched host's ProjectedPartition from the single saved-partition cache + thin runtime overlay. */
export function refreshProjectedPartition(args: {
  hostId: WorkspaceSessionPartitionId
  store: ProjectionStore | null
  cached: ProjectedPartition | undefined
  pending: Set<string> | 'whole' | undefined
}): { partition: ProjectedPartition; routeKeys: readonly string[] | 'whole' | null } {
  const { hostId, store, cached, pending } = args
  const session = store?.getWorkspaceSession?.(hostId)
  if (!session) {
    return {
      partition: new ProjectedPartition(hostId, null, null, null),
      routeKeys: cached?.session ? 'whole' : null
    }
  }
  const bindingVersion = store?.getPtyBindingGenerationVersion?.(hostId)
  const canCacheOverlay =
    store?.getPtyBindingGeneration === undefined || bindingVersion !== undefined
  const held = store?.getHeldLayouts?.(hostId)
  if (
    cached &&
    pending === undefined &&
    canCacheOverlay &&
    cached.matchesRuntime(session, bindingVersion, held)
  ) {
    return { partition: cached, routeKeys: null }
  }
  const base = readSavedPartition(hostId, session, store, {
    expectedPreviousSession: cached?.session ?? undefined,
    written: pending
  })
  const overlay = createPartitionOverlay(hostId, session, base.load, store)
  const baseDelta =
    cached?.baseLoad && !overlay.fallbackLoaded && !cached.overlay?.fallbackLoaded
      ? partialLoadDeltaBetween(cached.baseLoad, base.load)
      : null
  let next: ProjectedPartition
  let routeKeys: readonly string[] | 'whole'
  if (cached && baseDelta !== null) {
    const dirtyKeys = new Set(baseDelta.keys)
    if (!canCacheOverlay || bindingVersion !== cached.bindingVersion || held !== cached.held) {
      for (const key of [
        ...(cached.overlay?.overlaidKeys ?? []),
        ...(cached.overlay?.loneEmptyGroupKeys ?? []),
        ...overlay.overlaidKeys,
        ...overlay.loneEmptyGroupKeys
      ]) {
        dirtyKeys.add(key)
      }
    }
    const dirtyList = [...dirtyKeys]
    const loneEmptyChanged = !sameStringArray(
      cached.overlay?.loneEmptyGroupKeys ?? [],
      overlay.loneEmptyGroupKeys
    )
    const prevLoaded = cached.cachedLoaded()
    const carriedDelta = !prevLoaded ? cached.previousDeltaOf() : undefined
    const previousDelta: PreviousOverlayDelta | undefined =
      !baseDelta.moved && !loneEmptyChanged
        ? prevLoaded
          ? { loaded: prevLoaded, changedKeys: dirtyList }
          : carriedDelta && carriedDelta.changedKeys !== null
            ? {
                loaded: carriedDelta.loaded,
                changedKeys: [...new Set([...carriedDelta.changedKeys, ...dirtyList])]
              }
            : undefined
        : undefined
    next = cached.updated({
      session,
      baseLoad: base.load,
      overlay,
      bindingVersion: canCacheOverlay ? bindingVersion : undefined,
      held,
      dirtyKeys: dirtyList,
      baseWorkspaces: base.workspaces,
      previousDelta
    })
    routeKeys = dirtyList
  } else {
    recordLayoutFallback('projection.partition_whole_refresh')
    next = new ProjectedPartition(
      hostId,
      session,
      base.load,
      overlay,
      canCacheOverlay ? bindingVersion : undefined,
      held
    )
    routeKeys = 'whole'
  }
  verifyOverlaidPartition({
    hostId,
    session,
    store,
    reloaded: () => next.loaded!,
    published: next.cachedPublished(),
    written: pending && pending !== 'whole' ? pending : new Set()
  })
  return { partition: next, routeKeys }
}

/** Incrementally re-route only dirty, pending, and twin-diffed keys into `published`. */
export function applyIncrementalProjectionRoutes(args: {
  published: Map<string, ProjectedLayout>
  partitions: ReadonlyMap<WorkspaceSessionPartitionId, ProjectedPartition>
  dirtyRouteKeys: Set<string>
  twinRouteDiff: ReadonlySet<string> | null
  pending: ReadonlyMap<WorkspaceSessionPartitionId, Set<string> | 'whole'>
  homeOf: (key: string, unroutable: Set<string>) => WorkspaceSessionPartitionId | null
}): Set<string> {
  const { published, partitions, dirtyRouteKeys, twinRouteDiff, pending, homeOf } = args
  const changedKeys = new Set<string>()
  const touchedKeys = new Set<string>(dirtyRouteKeys)
  dirtyRouteKeys.clear()
  if (twinRouteDiff) {
    for (const id of twinRouteDiff) {
      touchedKeys.add(id)
      const wsKey = worktreeWorkspaceKey(id)
      if (wsKey !== id) {
        touchedKeys.add(wsKey)
      }
    }
  }
  for (const keys of pending.values()) {
    if (keys !== 'whole') {
      for (const key of keys) {
        touchedKeys.add(key)
      }
    }
  }
  if (touchedKeys.size > 0) {
    const unroutable = new Set<string>()
    for (const key of touchedKeys) {
      const home = homeOf(key, unroutable)
      if (unroutable.has(key)) {
        continue
      }
      const workspace = home ? partitions.get(home)?.workspaces().get(key) : undefined
      const previous = published.get(key)
      if (workspace) {
        if (previous !== workspace) {
          published.set(key, workspace)
          changedKeys.add(key)
        }
      } else if (previous !== undefined) {
        published.delete(key)
        changedKeys.add(key)
      }
    }
  }
  return changedKeys
}
