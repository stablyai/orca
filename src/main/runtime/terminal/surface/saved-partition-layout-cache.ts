// Share one loaded partition per saved WorkspaceSessionState (incrementally reloading changed workspaces on writes) across chat-tab lookups, sessionTabsOf, and unwatched partition reads.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  diffJsonValues,
  diffStringOrder,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { VIEW_SESSION_FIELDS } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  WORKSPACE_FIELDS,
  workspaceMembership
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import { clonePartitionRefs } from './deferred-partition-merge'
import {
  loadWholePartition,
  reloadWorkspaces,
  type PartitionLoad
} from './workspace-layout-partition-reload'

const WORKSPACE_MAP_FIELDS: ReadonlySet<string> = new Set<string>(WORKSPACE_FIELDS)

// workspace-layout-load-workspace.ts places orphan browser records into activeGroupIdByWorktree[key],
// so a view-only change to it must reload that workspace rather than skipping it as a pure view field.
const WORKSPACE_SCOPED_VIEW_FIELDS: ReadonlySet<string> = new Set(['activeGroupIdByWorktree'])

const PURE_VIEW_FIELDS: ReadonlySet<string> = new Set<string>(
  VIEW_SESSION_FIELDS.filter((field) => !WORKSPACE_SCOPED_VIEW_FIELDS.has(field))
)

const MAX_DIFFED_WORKSPACES = 64

type LastPartition = {
  session: WorkspaceSessionState
  load: PartitionLoad
}

const bySession = new WeakMap<
  WorkspaceSessionState,
  Map<ExecutionHostId, LoadedWorkspaceLayoutRead>
>()

/** Store or runtime instance owning a host partition cache; released automatically on GC. */
export type SavedPartitionCacheOwner = WeakKey

// Keyed weakly by the owning store so profile switches release every host's partition automatically.
const lastByOwner = new WeakMap<SavedPartitionCacheOwner, Map<ExecutionHostId, LastPartition>>()

function partitionFacts(loaded: LoadedWorkspaceLayoutRead) {
  const { tabLabels, terminalRows, scrollback, browserTabs } = loaded.facts
  return { tabLabels, terminalRows, scrollback, browserTabs }
}

function verifySavedPartitionRead(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  actual: LoadedWorkspaceLayoutRead,
  source: 'session-cache' | 'incremental-reload'
): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    workspaceKeys(session).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expected = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  const diffs: string[] = []
  const orderDiff = diffStringOrder(
    'layout.workspaces.order',
    Object.keys(actual.layout.workspaces),
    Object.keys(expected.layout.workspaces)
  )
  if (orderDiff) {
    diffs.push(orderDiff)
  }
  diffs.push(
    ...diffJsonValues('layout.workspaces', actual.layout.workspaces, expected.layout.workspaces),
    ...diffJsonValues('desktopView', actual.desktopView, expected.desktopView),
    ...diffJsonValues('facts', partitionFacts(actual), partitionFacts(expected))
  )
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'saved-partition-layout-cache',
      `host=${hostId} source=${source}`,
      diffs
    )
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Workspace keys whose records changed between two immutable sessions; null if any non-workspace/non-view field changed or too many workspaces differ. */
function diffChangedWorkspaces(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  previousRank: ReadonlyMap<string, number>
): Set<string> | null {
  const prevRecord: Record<string, unknown> = previous
  const nextRecord: Record<string, unknown> = next
  const written = new Set<string>()
  const fields = new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)])
  for (const field of fields) {
    const prevValue = prevRecord[field]
    const nextValue = nextRecord[field]
    if (prevValue === nextValue) {
      continue
    }
    if (PURE_VIEW_FIELDS.has(field)) {
      continue
    }
    const isWorkspaceView = WORKSPACE_SCOPED_VIEW_FIELDS.has(field)
    if (!WORKSPACE_MAP_FIELDS.has(field) && !isWorkspaceView) {
      return null
    }
    const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
    const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
    if ((prevValue !== undefined && !prevMap) || (nextValue !== undefined && !nextMap)) {
      return null
    }
    const recordKey = (key: string): boolean => {
      if (isWorkspaceView && !previousRank.has(key) && workspaceMembership(next, key) === 0) {
        return true
      }
      written.add(key)
      return written.size <= MAX_DIFFED_WORKSPACES
    }
    const keysOf = (map: Record<string, unknown> | undefined) => (map ? Object.keys(map) : [])
    for (const key of keysOf(nextMap)) {
      if (!prevMap || !Object.hasOwn(prevMap, key) || prevMap[key] !== nextMap![key]) {
        if (!recordKey(key)) {
          return null
        }
      }
    }
    for (const key of keysOf(prevMap)) {
      if (!nextMap || !Object.hasOwn(nextMap, key)) {
        if (!recordKey(key)) {
          return null
        }
      }
    }
  }
  return written
}

function storeSessionRead(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  loaded: LoadedWorkspaceLayoutRead
): void {
  let byHost = bySession.get(session)
  if (!byHost) {
    byHost = new Map()
    bySession.set(session, byHost)
  }
  byHost.set(hostId, loaded)
}

/** Share an immutable load (and a private copy of its incremental reload index) produced under a context proven equivalent to `nameBasedLoadContext()`. */
export function seedSavedPartitionRead(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  load: PartitionLoad,
  owner?: SavedPartitionCacheOwner | null
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  if (!bySession.get(session)?.has(hostId)) {
    storeSessionRead(hostId, session, load.loaded)
  }
  if (owner && load.refs) {
    const hosts = ownerHosts(owner)
    if (hosts.get(hostId)?.session !== session) {
      hosts.set(hostId, {
        session,
        load: { loaded: load.loaded, refs: clonePartitionRefs(load.refs) }
      })
    }
  }
}

function ownerHosts(owner: SavedPartitionCacheOwner): Map<ExecutionHostId, LastPartition> {
  let hosts = lastByOwner.get(owner)
  if (!hosts) {
    hosts = new Map()
    lastByOwner.set(owner, hosts)
  }
  return hosts
}

/** Release one removed host's cached partition, or every host held for `owner` when `hostId` is omitted. */
export function forgetSavedPartitionLayout(
  owner: SavedPartitionCacheOwner,
  hostId?: ExecutionHostId
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  if (hostId === undefined) {
    lastByOwner.delete(owner)
    return
  }
  lastByOwner.get(owner)?.delete(hostId)
}

/** Drop cached partitions for hosts no longer present on `owner`. */
export function pruneSavedPartitionHosts(
  owner: SavedPartitionCacheOwner,
  activeHostIds: readonly ExecutionHostId[]
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const hosts = lastByOwner.get(owner)
  if (!hosts || hosts.size === 0) {
    return
  }
  const active = new Set(activeHostIds)
  for (const hostId of hosts.keys()) {
    if (!active.has(hostId)) {
      hosts.delete(hostId)
    }
  }
}

/** Read-only saved partition layout, loaded once per session reference and incrementally updated across workspace-scoped writes when `owner` is supplied. */
export function readSavedPartitionLayout(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  owner?: SavedPartitionCacheOwner | null
): LoadedWorkspaceLayoutRead {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  }
  const cached = bySession.get(session)?.get(hostId)
  if (cached) {
    verifySavedPartitionRead(hostId, session, cached, 'session-cache')
    return cached
  }
  const context = nameBasedLoadContext()
  const hosts = owner ? ownerHosts(owner) : undefined
  const previous = hosts?.get(hostId)
  if (previous && previous.load.refs) {
    const written = diffChangedWorkspaces(previous.session, session, previous.load.refs.rank)
    if (written !== null) {
      const reloaded = reloadWorkspaces(hostId, previous.load, session, written, context)
      if (reloaded) {
        storeSessionRead(hostId, session, reloaded.load.loaded)
        hosts!.set(hostId, { session, load: reloaded.load })
        verifySavedPartitionRead(hostId, session, reloaded.load.loaded, 'incremental-reload')
        return reloaded.load.loaded
      }
    }
  }
  const whole = loadWholePartition(hostId, session, context)
  storeSessionRead(hostId, session, whole.loaded)
  hosts?.set(hostId, { session, load: whole })
  return whole.loaded
}
