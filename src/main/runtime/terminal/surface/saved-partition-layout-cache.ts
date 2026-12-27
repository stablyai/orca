// Share one loaded partition per saved WorkspaceSessionState (incrementally reloading changed workspaces on writes) across all main readers: projection, stream, chat-tab lookups, sessionTabsOf, and unwatched reads.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  diffJsonValues,
  diffStringOrder,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import { diffChangedPartitionWorkspaces } from './saved-partition-session-diff'
import {
  buildViewWritePartitionAdvance,
  type SavedPartitionViewAdvanceInput
} from './saved-partition-view-advance'
import {
  loadWholePartition,
  MAX_RELOADED_WORKSPACES,
  reloadWorkspaces,
  type PartitionLoad
} from './workspace-layout-partition-reload'
import { recordLoadDelta } from './partition-load-delta'
import { recordPartialReloadDelta } from './workspace-layout-partition-merge'

type LastPartition = {
  session: WorkspaceSessionState
  load: PartitionLoad
}

type SessionReadGetter = () => LoadedWorkspaceLayoutRead

const bySession = new WeakMap<
  WorkspaceSessionState,
  Map<WorkspaceSessionPartitionId, SessionReadGetter>
>()

/** Store or runtime instance owning a host partition cache; released automatically on GC. */
export type SavedPartitionCacheOwner = WeakKey

// Keyed weakly by the owning store so profile switches release every host's partition automatically.
const lastByOwner = new WeakMap<
  SavedPartitionCacheOwner,
  Map<WorkspaceSessionPartitionId, LastPartition>
>()

export type SavedPartitionReadOptions = {
  /** Session the caller expects `owner` to hold when supplying a scoped `written` hint. */
  expectedPreviousSession?: WorkspaceSessionState
  /** Scoped workspaces known written since `expectedPreviousSession`, or 'whole' when unscoped. */
  written?: ReadonlySet<string> | 'whole'
}

export type SavedPartitionReadResult = {
  load: PartitionLoad
  /** Reloaded workspace keys when incrementally updated; `[]` on cache hit; `null` on whole/unindexed load. */
  changedKeys: readonly string[] | null
  /** Freshly built workspaces from an incremental reload, readable without materializing `load.loaded`. */
  workspaces?: ReadonlyMap<string, WorkspaceLayout>
  source: 'owner-cache' | 'session-cache' | 'incremental-reload' | 'whole-load'
}

function partitionFacts(loaded: LoadedWorkspaceLayoutRead) {
  const { tabLabels, terminalRows, scrollback, browserTabs } = loaded.facts
  return { tabLabels, terminalRows, scrollback, browserTabs }
}

function verifySavedPartitionRead(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  actual: LoadedWorkspaceLayoutRead,
  source: 'session-cache' | 'incremental-reload',
  allowLargePartition = false
): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    (!allowLargePartition && workspaceKeys(session).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES)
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

function makeSessionReadGetter(load: PartitionLoad): SessionReadGetter {
  if (!load.pending) {
    const loaded = load.loaded
    return () => loaded
  }
  // Defer materialization until `.loaded` is read, then drop the PartitionLoad ref so bySession does not retain refs.
  let materialized: LoadedWorkspaceLayoutRead | undefined
  let source: PartitionLoad | undefined = load
  return () => {
    if (!materialized) {
      materialized = source!.loaded
      source = undefined
    }
    return materialized
  }
}

function storeSessionRead(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  load: PartitionLoad
): void {
  let byHost = bySession.get(session)
  if (!byHost) {
    byHost = new Map()
    bySession.set(session, byHost)
  }
  byHost.set(hostId, makeSessionReadGetter(load))
}

function ownerHosts(
  owner: SavedPartitionCacheOwner
): Map<WorkspaceSessionPartitionId, LastPartition> {
  let hosts = lastByOwner.get(owner)
  if (!hosts) {
    hosts = new Map()
    lastByOwner.set(owner, hosts)
  }
  return hosts
}

/** Add the workspaces holding each share ref as of the last cached load; null when no indexed load exists. */
export function savedPartitionRefHolders(
  owner: SavedPartitionCacheOwner | null | undefined,
  hostId: WorkspaceSessionPartitionId,
  workspaces: ReadonlySet<string>,
  refs: ReadonlySet<string> | undefined
): ReadonlySet<string> | null {
  if (!refs?.size) {
    return workspaces
  }
  const byKey = owner ? lastByOwner.get(owner)?.get(hostId)?.load.refs?.byKey : undefined
  if (!byKey) {
    return null
  }
  const written = new Set(workspaces)
  for (const ref of refs) {
    byKey.keysFor(ref).forEach((key) => written.add(key))
  }
  return written
}

/** Release one removed host's cached partition, or every host held for `owner` when `hostId` is omitted. */
export function forgetSavedPartitionLayout(
  owner: SavedPartitionCacheOwner,
  hostId?: WorkspaceSessionPartitionId
): void {
  if (hostId === undefined) {
    lastByOwner.delete(owner)
    return
  }
  lastByOwner.get(owner)?.delete(hostId)
}

/** Drop cached partitions for hosts no longer present on `owner`. */
export function pruneSavedPartitionHosts(
  owner: SavedPartitionCacheOwner,
  activeHostIds: readonly WorkspaceSessionPartitionId[]
): void {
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

/** Shared name-based saved partition load, lazily materialized and incrementally updated on workspace-scoped writes. */
export function readSavedPartition(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  owner?: SavedPartitionCacheOwner | null,
  options?: SavedPartitionReadOptions
): SavedPartitionReadResult {
  const hosts = owner ? ownerHosts(owner) : undefined
  const previous = hosts?.get(hostId)
  if (previous && previous.session === session) {
    return { load: previous.load, changedKeys: [], source: 'owner-cache' }
  }
  const context = nameBasedLoadContext()
  if (previous && previous.load.refs) {
    let written: ReadonlySet<string> | null = null
    let viewOnlyKeys: readonly string[] | undefined
    const scopedWritten =
      options?.written &&
      options.written !== 'whole' &&
      options.expectedPreviousSession === previous.session
        ? options.written
        : null
    if (scopedWritten && scopedWritten.size <= MAX_RELOADED_WORKSPACES) {
      written = scopedWritten
    } else {
      const diff = diffChangedPartitionWorkspaces(previous.session, session, previous.load.refs)
      if (diff) {
        written = diff.written
        viewOnlyKeys = diff.viewOnlyKeys
      } else if (scopedWritten) {
        // Large pure-deletion batches (e.g. repo removal > MAX_RELOADED_WORKSPACES) still reload incrementally in reloadWorkspaces.
        written = scopedWritten
      }
    }
    if (written !== null) {
      const reloaded = reloadWorkspaces(
        hostId,
        previous.load,
        session,
        written,
        context,
        viewOnlyKeys
      )
      if (reloaded) {
        storeSessionRead(hostId, session, reloaded.load)
        hosts!.set(hostId, { session, load: reloaded.load })
        return {
          load: reloaded.load,
          changedKeys: reloaded.keys,
          workspaces: reloaded.workspaces,
          source: 'incremental-reload'
        }
      }
    }
  }
  if (!previous) {
    const sessionGetter = bySession.get(session)?.get(hostId)
    if (sessionGetter) {
      return { load: { loaded: sessionGetter() }, changedKeys: null, source: 'session-cache' }
    }
  }
  recordLayoutFallback('saved_partition.whole_load')
  const whole = loadWholePartition(hostId, session, context)
  storeSessionRead(hostId, session, whole)
  hosts?.set(hostId, { session, load: whole })
  return { load: whole, changedKeys: null, source: 'whole-load' }
}

/** Return an already-cached saved partition load without triggering a whole-partition load on miss. */
export function peekSavedPartition(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  owner?: SavedPartitionCacheOwner | null
): PartitionLoad | null {
  const previous = owner ? lastByOwner.get(owner)?.get(hostId) : undefined
  if (previous && previous.session === session) {
    return previous.load
  }
  const sessionGetter = bySession.get(session)?.get(hostId)
  if (sessionGetter) {
    return { loaded: sessionGetter() }
  }
  return null
}

/** Advance a cached saved partition after a view/fact-only window save without calling `loadWholePartition`. */
export function advanceSavedPartitionForViewWrite(args: SavedPartitionViewAdvanceInput): boolean {
  const { hostId, previousSession, nextSession, owner } = args
  const hosts = owner ? lastByOwner.get(owner) : undefined
  const previous = hosts?.get(hostId)
  const built =
    previous && previous.session === previousSession
      ? buildViewWritePartitionAdvance({ ...args, previousLoad: previous.load })
      : null
  if (!previous || !built) {
    return false
  }
  recordPartialReloadDelta(built.nextLoaded, {
    previous: built.prevLoaded,
    keys: built.deltaKeys,
    moved: false
  })
  const nextLoad: PartitionLoad = { loaded: built.nextLoaded, refs: previous.load.refs }
  recordLoadDelta(nextLoad, previous.load, built.deltaKeys, false)
  storeSessionRead(hostId, nextSession, nextLoad)
  hosts!.set(hostId, { session: nextSession, load: nextLoad })
  verifySavedPartitionRead(hostId, nextSession, built.nextLoaded, 'incremental-reload', true)
  return true
}

/** Read-only saved partition layout, loaded once per session reference and incrementally updated across workspace-scoped writes when `owner` is supplied. */
export function readSavedPartitionLayout(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  owner?: SavedPartitionCacheOwner | null
): LoadedWorkspaceLayoutRead {
  const result = readSavedPartition(hostId, session, owner)
  const loaded = result.load.loaded
  if (result.source !== 'whole-load') {
    verifySavedPartitionRead(
      hostId,
      session,
      loaded,
      result.source === 'incremental-reload' ? 'incremental-reload' : 'session-cache'
    )
  }
  return loaded
}
