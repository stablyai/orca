// Refresh one host's ProjectedPartition or unwatched overlaid read from the single saved-partition cache + thin runtime overlay.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { verifyPartialPartitionReload } from './partition-reload-oracle'
import {
  ProjectedPartition,
  runtimeLayoutLoadContext,
  type PreviousOverlayDelta,
  type ProjectedLayout,
  type ProjectionStore
} from './projected-layout-partition'
import { recordProjectedPartitionDelta } from './projected-partition-workspace-read'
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

function verifyOverlaidPartition(args: {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
  store: ProjectionStore | null
  reloaded: () => LoadedWorkspaceLayoutRead
  published: ReadonlyMap<string, ProjectedLayout> | null
  written: ReadonlySet<string>
}): void {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyPartialPartitionReload({
      hostId: args.hostId,
      session: args.session,
      context: runtimeLayoutLoadContext(args.store, args.hostId),
      reloaded: args.reloaded(),
      published: args.published,
      written: args.written
    })
  }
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || bindingVersion === undefined) {
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      recordLayoutFallback('projection.unwatched_whole_load')
    }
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
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    if (cached && pending === undefined && cached.session === session) {
      return { partition: cached, routeKeys: null }
    }
    const loaded = loadWorkspaceLayoutWithoutReport(
      hostId,
      session,
      runtimeLayoutLoadContext(store, hostId)
    )
    return {
      partition: new ProjectedPartition(hostId, session, { loaded }, null),
      routeKeys: 'whole'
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
    recordProjectedPartitionDelta(next, {
      previous: cached,
      keys: dirtyList,
      moved: baseDelta.moved || loneEmptyChanged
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
    reloaded: () => next.loadedForOracle()!,
    published: next.cachedPublished(),
    written: pending && pending !== 'whole' ? pending : new Set()
  })
  return { partition: next, routeKeys }
}
