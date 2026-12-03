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
import type {
  LoadedWorkspaceLayoutRead,
  WorkspaceLayoutLoadContext
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import { verifyPartialPartitionReload } from './partition-reload-oracle'
import {
  loadWholePartition,
  reloadWorkspaces,
  type PartitionLoad
} from './workspace-layout-partition-reload'

const WORKSPACE_MAP_FIELDS: ReadonlySet<string> = new Set([
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
])

const VIEW_FIELD_SET: ReadonlySet<string> = new Set<string>(VIEW_SESSION_FIELDS)

const MAX_DIFFED_WORKSPACES = 64

type LastPartition = {
  session: WorkspaceSessionState
  load: PartitionLoad
}

const bySession = new WeakMap<
  WorkspaceSessionState,
  Map<ExecutionHostId, LoadedWorkspaceLayoutRead>
>()
const lastByHost = new Map<ExecutionHostId, LastPartition>()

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
  next: WorkspaceSessionState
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
    if (VIEW_FIELD_SET.has(field)) {
      continue
    }
    if (!WORKSPACE_MAP_FIELDS.has(field)) {
      return null
    }
    const prevMap = isPlainRecord(prevValue) ? prevValue : undefined
    const nextMap = isPlainRecord(nextValue) ? nextValue : undefined
    if ((prevValue !== undefined && !prevMap) || (nextValue !== undefined && !nextMap)) {
      return null
    }
    const keysOf = (map: Record<string, unknown> | undefined) => (map ? Object.keys(map) : [])
    for (const key of keysOf(nextMap)) {
      if (!prevMap || !Object.hasOwn(prevMap, key) || prevMap[key] !== nextMap![key]) {
        written.add(key)
        if (written.size > MAX_DIFFED_WORKSPACES) {
          return null
        }
      }
    }
    for (const key of keysOf(prevMap)) {
      if (!nextMap || !Object.hasOwn(nextMap, key)) {
        written.add(key)
        if (written.size > MAX_DIFFED_WORKSPACES) {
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

/** Read-only saved partition layout, loaded once per session reference and incrementally updated across workspace-scoped writes. */
export function readSavedPartitionLayout(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState
): LoadedWorkspaceLayoutRead {
  const cached = bySession.get(session)?.get(hostId)
  if (cached) {
    verifySavedPartitionRead(hostId, session, cached, 'session-cache')
    return cached
  }
  const context = nameBasedLoadContext()
  const previous = lastByHost.get(hostId)
  if (previous && previous.load.refs) {
    const written = diffChangedWorkspaces(previous.session, session)
    if (written !== null) {
      const reloaded = reloadWorkspaces(hostId, previous.load, session, written, context)
      if (reloaded) {
        storeSessionRead(hostId, session, reloaded.load.loaded)
        lastByHost.set(hostId, { session, load: reloaded.load })
        verifySavedPartitionRead(hostId, session, reloaded.load.loaded, 'incremental-reload')
        return reloaded.load.loaded
      }
    }
  }
  const whole = loadWholePartition(hostId, session, context)
  storeSessionRead(hostId, session, whole.loaded)
  lastByHost.set(hostId, { session, load: whole })
  return whole.loaded
}

type UnwatchedEntry = {
  session: WorkspaceSessionState
  views: PartitionHeldLayout | undefined
  bindingVersion: number
  loaded: LoadedWorkspaceLayoutRead
}

/** Per-projection cache for unwatched reads before any layout subscriber attaches; shares readSavedPartitionLayout at cold start. */
export class UnwatchedPartitionCache {
  private readonly entries = new Map<ExecutionHostId, UnwatchedEntry>()

  clear(): void {
    this.entries.clear()
  }

  read(args: {
    hostId: ExecutionHostId
    session: WorkspaceSessionState
    views: PartitionHeldLayout | undefined
    bindingVersion: number | undefined
    context: () => WorkspaceLayoutLoadContext
    loadFresh: () => LoadedWorkspaceLayoutRead | null
  }): LoadedWorkspaceLayoutRead | null {
    const { hostId, session, views, bindingVersion, context, loadFresh } = args
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return loadFresh()
    }
    if ((!views || Object.keys(views).length === 0) && bindingVersion === 0) {
      return readSavedPartitionLayout(hostId, session)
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
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isMainLayoutCacheOracleEnabled()
      ) {
        verifyPartialPartitionReload({
          hostId,
          session,
          context: context(),
          reloaded: cached.loaded,
          published: null,
          written: new Set()
        })
      }
      return cached.loaded
    }
    const loaded = loadFresh()
    if (loaded) {
      this.entries.set(hostId, { session, views, bindingVersion, loaded })
    }
    return loaded
  }
}
