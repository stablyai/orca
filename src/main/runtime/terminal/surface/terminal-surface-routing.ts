import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { savedWorkspaceRoutingCatalog } from '../../../persistence/profile-save-domains'
import type { StateWriteOptions } from '../../../persistence/loading-store/profile-writing/write-scheduling'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'

export type TerminalSurfaceIndexDeps = {
  /** Main's one layout projection, which the layout stream publishes from. */
  reads: () => WorkspaceLayoutReads | null
  /** Every session partition the Store holds. */
  hostIds: () => readonly WorkspaceSessionPartitionId[]
  /** The partition that owns a workspace key; null when none does. */
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
  savedSession?: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | null
  cacheOwner?: () => Parameters<typeof loadChatTabLayout>[3]
  onStateWritten?: (
    listener: (domains?: readonly string[], options?: StateWriteOptions) => void
  ) => (() => void) | undefined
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
    deps.onStateWritten?.((domains, options) => {
      if (savedWorkspaceRoutingCatalog(domains, options)) {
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
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null,
  key: string
): WorkspaceSessionPartitionId | null {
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
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
): Map<string, WorkspaceSessionPartitionId | null> {
  const routes = new Map<string, WorkspaceSessionPartitionId | null>()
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

/** A local workspace's terminal tab left in a server's partition that no owner partition holds. */
export function spilledTerminalTab(
  workspace: WorkspaceLayout,
  tab: LayoutTab,
  held: { tabIds: ReadonlySet<string>; ptyIds: ReadonlySet<string> },
  isForeignBinding: (ptyId: string) => boolean
): boolean {
  return (
    tab.kind === 'terminal' &&
    !held.tabIds.has(tab.entityId) &&
    !collectLayoutLeafIdsInOrder(tab.panes.root).some((leafId) => {
      const ptyId = workspace.leaves?.[leafId]?.ptyId
      // A terminal a paired server runs is that server's, not a local tab an older build spilled.
      return ptyId !== undefined && (held.ptyIds.has(ptyId) || isForeignBinding(ptyId))
    })
  )
}

/** Paired-runtime ids name a foreign host whose terminals never register here; their saved binding stands without a local record. */
export function pairedRuntimeHostOfBinding(ptyId: string): ExecutionHostId | 'foreign' | null {
  return isRemoteRuntimePtyId(ptyId) ? getPtyExecutionHost(ptyId) : null
}

export type RuntimeSpillCandidate = {
  hostId: WorkspaceSessionPartitionId
  partition: LoadedWorkspaceLayoutRead
  key: string
  workspace: WorkspaceLayout
}

/** Local workspaces with terminal tabs present in runtime:* partitions that might hold spilled tabs. */
export function collectRuntimeSpillCandidates(
  hostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): RuntimeSpillCandidate[] {
  const candidates: RuntimeSpillCandidate[] = []
  for (const [at, hostId] of hostIds.entries()) {
    const partition = loaded[at]
    if (!partition || parseExecutionHostId(hostId)?.kind !== 'runtime') {
      continue
    }
    for (const [key, workspace] of Object.entries(partition.layout.workspaces)) {
      if (
        routes.get(key) === LOCAL_EXECUTION_HOST_ID &&
        workspace.tabs.some((tab) => tab.kind === 'terminal')
      ) {
        candidates.push({ hostId, partition, key, workspace })
      }
    }
  }
  return candidates
}

/** Keys present in both maps whose routed home changed (capped at 64 so bulk re-routes rebuild once). */
export function diffChangedRoutes(
  previous: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  next: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  samePartitions: boolean
): Set<string> | null {
  if (samePartitions && previous.size !== next.size) {
    return null
  }
  const changed = new Set<string>()
  for (const [key, prevHome] of previous) {
    if (next.has(key) && next.get(key) !== prevHome) {
      changed.add(key)
      if (changed.size > 64) {
        return null
      }
    }
  }
  return changed
}

/** Add a key (and its workspace key alias) to the stale-route set, returning `'all'` once past the 64-key cap. */
export function addStaleRouteKeys(
  staleRouteKeys: Set<string> | 'all',
  keys: Iterable<string>
): Set<string> | 'all' {
  if (staleRouteKeys === 'all') {
    return 'all'
  }
  for (const key of keys) {
    staleRouteKeys.add(key)
    const wsKey = worktreeWorkspaceKey(key)
    if (wsKey !== key) {
      staleRouteKeys.add(wsKey)
    }
    if (staleRouteKeys.size > 64) {
      return 'all'
    }
  }
  return staleRouteKeys
}

export function applyRouteChanges(
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  routesToDelete: ReadonlySet<string>,
  routesToSet: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): Map<string, WorkspaceSessionPartitionId | null> | null {
  if (routesToDelete.size === 0 && routesToSet.size === 0) {
    return null
  }
  const nextRoutes = new Map(routes)
  for (const key of routesToDelete) {
    nextRoutes.delete(key)
  }
  for (const [key, home] of routesToSet) {
    nextRoutes.set(key, home)
  }
  return nextRoutes
}

/** Saved rows from their owning partition, without constructing main's live surface index. */
export function savedSessionTabsOf(
  worktreeId: string,
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null,
  savedSession?: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | null,
  cacheOwner?: Parameters<typeof loadChatTabLayout>[3]
): ProjectedSessionTabs | null {
  const hostId = resolveHomeHost(homeHostId, worktreeId)
  const session = hostId ? savedSession?.(hostId) : null
  if (!hostId || !session) {
    return null
  }
  const { loaded } = loadChatTabLayout(hostId, session, worktreeId, cacheOwner)
  const ws = loaded.layout.workspaces[worktreeId]
  return ws ? projectSessionTabs(worktreeId, ws, loaded.desktopView, loaded.facts, false) : null
}
