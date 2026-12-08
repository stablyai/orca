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
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  savedWorkspaceCatalog,
  savedWorkspaceRoutingCatalog
} from '../../../persistence/profile-save-domains'
import type { StateWriteOptions } from '../../../persistence/loading-store/profile-writing/write-scheduling'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'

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
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN
          ? savedWorkspaceRoutingCatalog(domains, options)
          : savedWorkspaceCatalog(domains)
      ) {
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

/** True when any affected worktree's route, host list, or listing token changed since the last projection. */
export function worktreeRoutingChanged(args: {
  worktreeIds: Iterable<string>
  hostIds: readonly WorkspaceSessionPartitionId[]
  projectedHostIds: readonly WorkspaceSessionPartitionId[]
  listingToken: unknown
  projectedListingToken: unknown
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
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

/** Local workspaces with terminal tabs present in runtime:* partitions that might hold spilled tabs. */
export function collectRuntimeSpillCandidates(
  hostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): WorkspaceLayout[] {
  const candidates: WorkspaceLayout[] = []
  for (const [at, hostId] of hostIds.entries()) {
    if (parseExecutionHostId(hostId)?.kind !== 'runtime') {
      continue
    }
    for (const [key, workspace] of Object.entries(loaded[at]?.layout.workspaces ?? {})) {
      if (
        routes.get(key) === LOCAL_EXECUTION_HOST_ID &&
        workspace.tabs.some((tab) => tab.kind === 'terminal')
      ) {
        candidates.push(workspace)
      }
    }
  }
  return candidates
}

/** True only when a runtime:* partition holds a spilled local terminal tab not already owned by a local partition. */
export function hasActualRuntimeSpill(
  candidates: readonly WorkspaceLayout[],
  tabOwnerByTabId: ReadonlyMap<string, string>,
  heldPtyIds: ReadonlySet<string>
): boolean {
  if (candidates.length === 0) {
    return false
  }
  const held = { tabIds: new Set(tabOwnerByTabId.keys()), ptyIds: heldPtyIds }
  return candidates.some((workspace) =>
    workspace.tabs.some((tab) =>
      spilledTerminalTab(
        workspace,
        tab,
        held,
        (ptyId) => pairedRuntimeHostOfBinding(ptyId) !== null
      )
    )
  )
}
