// Per-projection cache for unwatched reads before any layout subscriber attaches; shares readSavedPartitionLayout at cold start.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { verifyPartialPartitionReload } from './partition-reload-oracle'
import {
  forgetSavedPartitionLayout,
  pruneSavedPartitionHosts,
  readSavedPartitionLayout,
  type SavedPartitionCacheOwner
} from './saved-partition-layout-cache'

type UnwatchedEntry = {
  session: WorkspaceSessionState
  views: PartitionHeldLayout | undefined
  bindingVersion: number
  loaded: LoadedWorkspaceLayoutRead
}

function verifyUnwatchedRead(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  context: () => WorkspaceLayoutLoadContext,
  reloaded: LoadedWorkspaceLayoutRead
): void {
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyPartialPartitionReload({
      hostId,
      session,
      context: context(),
      reloaded,
      published: null,
      written: new Set()
    })
  }
}

export class UnwatchedPartitionCache {
  private readonly entries = new Map<WorkspaceSessionPartitionId, UnwatchedEntry>()

  clear(owner?: SavedPartitionCacheOwner | null): void {
    this.entries.clear()
    if (owner) {
      forgetSavedPartitionLayout(owner)
    }
  }

  delete(hostId: WorkspaceSessionPartitionId, owner?: SavedPartitionCacheOwner | null): void {
    this.entries.delete(hostId)
    if (owner) {
      forgetSavedPartitionLayout(owner, hostId)
    }
  }

  pruneHosts(
    owner: SavedPartitionCacheOwner | null,
    activeHostIds: readonly WorkspaceSessionPartitionId[]
  ): void {
    if (owner) {
      pruneSavedPartitionHosts(owner, activeHostIds)
    }
  }

  read(args: {
    hostId: WorkspaceSessionPartitionId
    session: WorkspaceSessionState
    owner: SavedPartitionCacheOwner | null
    views: PartitionHeldLayout | undefined
    bindingVersion: number | undefined
    context: () => WorkspaceLayoutLoadContext
    loadFresh: () => LoadedWorkspaceLayoutRead | null
  }): LoadedWorkspaceLayoutRead | null {
    const { hostId, session, owner, views, bindingVersion, context, loadFresh } = args
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return loadFresh()
    }
    if ((!views || Object.keys(views).length === 0) && bindingVersion === 0) {
      const loaded = readSavedPartitionLayout(hostId, session, owner)
      verifyUnwatchedRead(hostId, session, context, loaded)
      return loaded
    }
    if (bindingVersion === undefined) {
      return loadFresh()
    }
    const cached = this.entries.get(hostId)
    if (
      cached &&
      cached.session === session &&
      cached.views === views &&
      cached.bindingVersion === bindingVersion
    ) {
      verifyUnwatchedRead(hostId, session, context, cached.loaded)
      return cached.loaded
    }
    const loaded = loadFresh()
    if (loaded) {
      this.entries.set(hostId, { session, views, bindingVersion, loaded })
    }
    return loaded
  }
}
