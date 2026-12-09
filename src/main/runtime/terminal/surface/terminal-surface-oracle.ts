// Compares TerminalSurfaceIndex, WorkspaceSurfaceCache, MainOwnedSessionRows, and republish caches against full recomputes.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  diffJsonValues,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { withMainRowFacts } from '../../session-tabs/layout/main-session-tab-rows'
import { withMainTabOrder } from '../../session-tabs/layout/main-session-tab-order'
import { mobileSnapshotUnchanged } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from './layout-cache-oracle-gate'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import {
  projectedWorkspacesByWorktree,
  type ProjectedWorkspace
} from './projected-workspaces-by-worktree'
import type { MainTerminalSurfaces, TerminalSurfaceIndex } from './terminal-surface-index'

function totalWorkspaceCount(loaded: readonly (LoadedWorkspaceLayoutRead | null)[]): number {
  let count = 0
  for (const partition of loaded) {
    if (partition) {
      count += Object.keys(partition.layout.workspaces).length
    }
  }
  return count
}

function summarizeProjectedWorkspaces(
  map: ReadonlyMap<string, ProjectedWorkspace>
): Record<string, { key: string; workspace: ProjectedWorkspace['workspace'] }> {
  const out: Record<string, { key: string; workspace: ProjectedWorkspace['workspace'] }> = {}
  for (const [worktreeId, entry] of map) {
    out[worktreeId] = { key: entry.key, workspace: entry.workspace }
  }
  return out
}

function summarizePaneFacts(paneFacts: MainTerminalSurfaces['paneFacts']): Record<string, unknown> {
  return Object.fromEntries(paneFacts)
}

/** Verify TerminalSurfaceIndex + WorkspaceSurfaceCache matches a full recompute with fresh routes. */
export function verifyTerminalSurfaceIndexResult(
  actual: MainTerminalSurfaces,
  actualProjectedWorkspaces: ReadonlyMap<string, ProjectedWorkspace>,
  actualRoutes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  hostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  homeOf: (key: string) => WorkspaceSessionPartitionId | null,
  projectFresh: (
    hostIds: readonly WorkspaceSessionPartitionId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  ) => MainTerminalSurfaces
): void {
  if (
    !isMainLayoutCacheOracleEnabled() ||
    totalWorkspaceCount(loaded) > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const freshRoutes = new Map<string, WorkspaceSessionPartitionId | null>(
    loaded.flatMap((partition) =>
      Object.keys(partition?.layout.workspaces ?? {}).map((key) => [key, homeOf(key)] as const)
    )
  )
  const expected = projectFresh(hostIds, loaded, freshRoutes)
  const expectedProjectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, freshRoutes)
  const diffs: string[] = []
  const worktreeDiff = diffStringSets('worktreeIds', actual.worktreeIds, expected.worktreeIds)
  if (worktreeDiff) {
    diffs.push(worktreeDiff)
  }
  diffs.push(
    ...diffJsonValues('tabs', actual.tabs, expected.tabs),
    ...diffJsonValues('leaves', actual.leaves, expected.leaves),
    ...diffJsonValues(
      'paneFacts',
      summarizePaneFacts(actual.paneFacts),
      summarizePaneFacts(expected.paneFacts)
    ),
    ...diffJsonValues('routes', Object.fromEntries(actualRoutes), Object.fromEntries(freshRoutes)),
    ...diffJsonValues(
      'projectedWorkspaces',
      summarizeProjectedWorkspaces(actualProjectedWorkspaces),
      summarizeProjectedWorkspaces(expectedProjectedWorkspaces)
    )
  )
  if (diffs.length > 0) {
    failMainLayoutCacheOracle(
      'terminal-surface-index',
      `hosts=${hostIds.length} workspaces=${totalWorkspaceCount(loaded)}`,
      diffs
    )
  }
}

/** Verify the by-terminal pane index matches a scan of the surfaces' leaves. */
export function verifyLeavesBindingPty(
  surfaces: MainTerminalSurfaces,
  ptyId: string,
  actual: MainTerminalSurfaces['leaves']
): void {
  if (
    surfaces.worktreeIds.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES ||
    !isMainLayoutCacheOracleEnabled()
  ) {
    return
  }
  const expected = surfaces.leaves.filter((leaf) => leaf.ptyId === ptyId)
  if (expected.length !== actual.length || expected.some((leaf, at) => leaf !== actual[at])) {
    failMainLayoutCacheOracle(
      'main-leaves-binding-pty',
      `pty=${ptyId}`,
      diffJsonValues('leaves', actual, expected)
    )
  }
}

/** Verify the by-leaf PTY index matches a scan of the surfaces' leaves. */
export function verifyMainPtysForPane(
  surfaces: MainTerminalSurfaces,
  leafId: string,
  actual: readonly string[]
): void {
  if (
    surfaces.worktreeIds.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES ||
    !isMainLayoutCacheOracleEnabled()
  ) {
    return
  }
  const expected: string[] = []
  for (const leaf of surfaces.leaves) {
    if (leaf.leafId === leafId && leaf.ptyId && !expected.includes(leaf.ptyId)) {
      expected.push(leaf.ptyId)
    }
  }
  if (expected.length !== actual.length || expected.some((id, at) => id !== actual[at])) {
    failMainLayoutCacheOracle(
      'main-ptys-for-pane',
      `leaf=${leafId}`,
      diffJsonValues('ptys', actual, expected)
    )
  }
}

function emptySessionRows(
  worktreeId: string
): NonNullable<ReturnType<TerminalSurfaceIndex['lastSessionTabsOf']>> {
  return {
    worktree: worktreeId,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabGroups: [],
    tabs: []
  }
}

/** Verify incremental MainOwnedSessionRows refresh matches a full recompute over the target workspaces. */
export function verifyMainOwnedSessionRowsState(args: {
  index: TerminalSurfaceIndex
  host: MainTerminalSurfacesHost
  surfaces: MainTerminalSurfaces
  targetWorktrees: ReadonlySet<string>
  unreportedWorktrees: ReadonlySet<string>
  context: string
}): void {
  const { index, host, surfaces, targetWorktrees, unreportedWorktrees, context } = args
  if (
    surfaces.worktreeIds.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES ||
    targetWorktrees.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const held = host.heldRows()
  const fence = host.fenceRowsReadOnly ?? host.fenceRows
  const diffs: string[] = []
  for (const worktreeId of targetWorktrees) {
    if (diffs.length >= 8) {
      break
    }
    const current = held.get(worktreeId)
    const owned = surfaces.worktreeIds.has(worktreeId)
    const report = host.viewOf(worktreeId)
    const unreported = !report
    const shown = unreported && unreportedWorktrees.has(worktreeId) ? current : undefined
    const projected = owned
      ? index.lastSessionTabsOf(worktreeId, report?.view, shown)
      : emptySessionRows(worktreeId)
    if (!projected || (!current && projected.tabs.length === 0)) {
      continue
    }
    const rows = withMainRowFacts(projected, {
      windowView: report?.fromWindow ? report.view : null,
      held: current,
      keepsRuntimePage: (row) => !!current && host.keepsRuntimePage(current, row),
      runtimePageIds: () => host.runtimePageIds(worktreeId),
      livePage: host.livePage
    })
    const instanceId = host.worktreeInstanceId(worktreeId)
    const fenced: RuntimeMobileSessionTabsSnapshot = fence({
      ...rows,
      worktree: worktreeId,
      ...(instanceId ? { worktreeInstanceId: instanceId } : {}),
      publicationEpoch: host.publicationEpoch(current?.publicationEpoch),
      snapshotVersion: (current?.snapshotVersion ?? 0) + 1,
      ...(current?.retiredTerminalSurfaces
        ? { retiredTerminalSurfaces: current.retiredTerminalSurfaces }
        : {})
    })
    // storeMobileSessionSnapshot applies withMainOrder before storing; match that normalization here.
    const orderProjected = owned ? index.lastSessionTabsOf(worktreeId, report?.view) : null
    const expected = orderProjected ? withMainTabOrder(fenced, orderProjected) : fenced
    if (!current) {
      diffs.push(
        `heldRows[${JSON.stringify(worktreeId)}]: missing in incremental, expected ${expected.tabs.length} tabs`
      )
    } else if (!mobileSnapshotUnchanged(current, expected)) {
      const { snapshotVersion: _cv, ...currentComparable } = current
      const { snapshotVersion: _ev, ...expectedComparable } = expected
      diffs.push(
        ...diffJsonValues(
          `heldRows[${JSON.stringify(worktreeId)}]`,
          currentComparable,
          expectedComparable
        )
      )
    }
  }
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('main-owned-session-rows', context, diffs)
  }
}

/** Verify cached republish state matches freshly projected surfaces. */
export function verifyInstalledMainSurfaces(
  installed: MainTerminalSurfaces,
  fresh: MainTerminalSurfaces,
  context: string
): void {
  if (fresh.worktreeIds.size > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const diffs: string[] = []
  const worktreeDiff = diffStringSets('worktreeIds', installed.worktreeIds, fresh.worktreeIds)
  if (worktreeDiff) {
    diffs.push(worktreeDiff)
  }
  diffs.push(
    ...diffJsonValues('tabs', installed.tabs, fresh.tabs),
    ...diffJsonValues('leaves', installed.leaves, fresh.leaves),
    ...diffJsonValues(
      'paneFacts',
      summarizePaneFacts(installed.paneFacts),
      summarizePaneFacts(fresh.paneFacts)
    )
  )
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('main-surface-republish', context, diffs)
  }
}

export function verifyComposedLeafCache(cached: unknown, fresh: unknown, leafKey: string): void {
  const diffs = diffJsonValues(`composedLeaf[${JSON.stringify(leafKey)}]`, cached, fresh)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('compose-main-terminal-surfaces', leafKey, diffs)
  }
}

export function verifyScheduledMainSurfaces(args: {
  refresh: 'all' | 'changed' | null
  alsoCount: number
  force: boolean
  verifyOwnedRows: (context: string) => void
  readyPublisher: boolean
  installed: MainTerminalSurfaces | null
  freshSurfaces: () => MainTerminalSurfaces
}): void {
  if (!isMainLayoutCacheOracleEnabled()) {
    return
  }
  if (args.refresh) {
    args.verifyOwnedRows(`schedule(refresh=${args.refresh},also=${args.alsoCount})`)
  }
  if (args.readyPublisher && args.installed !== null) {
    verifyInstalledMainSurfaces(
      args.installed,
      args.freshSurfaces(),
      `schedule-republish(force=${String(args.force)})`
    )
  }
}

export function verifyTitleSurfacesCache(
  cached: ReadonlySet<string>,
  rows: { tabs: readonly { type: string; id: string; resolvesSessionTitle?: boolean }[] }
): void {
  const fresh = new Set(
    rows.tabs.flatMap((tab) =>
      tab.type === 'terminal' && tab.resolvesSessionTitle ? [tab.id] : []
    )
  )
  const diff = diffStringSets('titleSurfaces', cached, fresh)
  if (diff) {
    failMainLayoutCacheOracle('session-title-surfaces-cache', `tabs=${rows.tabs.length}`, [diff])
  }
}
