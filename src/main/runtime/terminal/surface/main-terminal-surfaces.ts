// Publish main-owned workspace panes from Store layout changes, even without a window graph.

import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { mainPtysForPane } from './pty-pane-query'
import { TerminalSurfaceIndex, type MainTerminalSurfaces } from './terminal-surface-index'

/** The runtime a publisher belongs to; any runtime instance, held weakly. */
export type SurfacesOwner = WeakKey

const byRuntime = new WeakMap<SurfacesOwner, MainSurfacePublisher>()

/** The runtime's publisher of main's panes, made on its first graph. */
export function mainTerminalSurfaces(
  runtime: SurfacesOwner,
  host: () => MainTerminalSurfacesHost
): MainSurfacePublisher {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    throw new Error('layout_owner_disabled')
  }
  let state = byRuntime.get(runtime)
  if (!state) {
    state = new MainSurfacePublisher(host())
    byRuntime.set(runtime, state)
  }
  return state
}

/** The runtime's publisher when it has installed a graph; null before that. */
export function startedMainTerminalSurfaces(runtime: SurfacesOwner): MainSurfacePublisher | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const state = byRuntime.get(runtime)
  return state?.started ? state : null
}

/** Re-arm one reconcile on the runtime's layout stream and surface publisher if quit was aborted. */
export function resumeQuitAbortedRuntimeProjection(
  runtime: SurfacesOwner,
  stream: { resumeAfterQuitAborted(): void },
  restoreHeadlessGraph: () => void
): void {
  stream.resumeAfterQuitAborted()
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    byRuntime.get(runtime)?.resumeAfterQuitAborted()
  }
  restoreHeadlessGraph()
}

/** Merge a suppressed refresh request into pending quit-deferred row refresh state. */
export function mergeDeferredSurfaceRefresh(
  current: 'all' | 'changed' | null,
  also: Set<string>,
  only: Iterable<string> | undefined,
  changedOnly: boolean
): 'all' | 'changed' | null {
  if (only === undefined) {
    return current === 'all' || !changedOnly ? 'all' : 'changed'
  }
  if (current !== 'all') {
    for (const worktreeId of only) {
      also.add(worktreeId)
    }
  }
  return current
}

export function createMainTerminalSurfaceIndex(
  host: MainTerminalSurfacesHost,
  onChanged: () => void
): TerminalSurfaceIndex {
  return new TerminalSurfaceIndex({
    reads: host.reads,
    hostIds: () => {
      const all =
        host.store()?.getAllWorkspaceSessionPartitionIds?.() ??
        host.store()?.getWorkspaceSessionHostIds?.() ??
        []
      return host.isExcludedPartition
        ? all.filter((hostId) => !host.isExcludedPartition?.(hostId))
        : all
    },
    homeHostId: host.homeHostId,
    savedSession: (hostId) => host.store()?.getWorkspaceSession?.(hostId) ?? null,
    cacheOwner: () => host.store(),
    onStateWritten: (listener) => host.store()?.onStateWritten?.(listener),
    routeListingToken: host.routeListingToken,
    generatedTitlesEnabled: () => host.store()?.getSettings?.().tabAutoGenerateTitle === true,
    onChanged
  })
}

export function emptyMobileSessionTabsSnapshot(
  worktree: string,
  worktreeInstanceId: string | undefined,
  publicationEpoch: string
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    ...(worktreeInstanceId ? { worktreeInstanceId } : {}),
    publicationEpoch,
    snapshotVersion: 0,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}

/** Capture one main-surfaces snapshot for a batch of O(1) pane-to-PTY lookups; null before init. */
export function captureMainSurfacesPtysForPane(
  runtime: SurfacesOwner
): (paneKey: string) => readonly string[] | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return () => null
  }
  let captured: MainTerminalSurfaces | null | undefined
  return (paneKey) => {
    if (captured === undefined) {
      captured = byRuntime.get(runtime)?.surfaces() ?? null
    }
    return captured ? mainPtysForPane(captured, paneKey) : null
  }
}

/** O(1) main-layout PTY candidates for a pane key when main surfaces are active; null before init. */
export function mainSurfacesPtysForPane(
  runtime: SurfacesOwner,
  paneKey: string
): readonly string[] | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const publisher = byRuntime.get(runtime)
  return publisher ? mainPtysForPane(publisher.surfaces(), paneKey) : null
}

/** A terminal registered: routing may move, so the index re-reads it even before any graph. */
export function mainTerminalRegistered(
  runtime: SurfacesOwner,
  ptyId: string,
  worktreeId?: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  byRuntime.get(runtime)?.terminalRegistered(ptyId, worktreeId)
}

/** Main graphs include headless panes; graph membership alone no longer proves the window lists a tab. */
export function windowListsTab(
  runtime: SurfacesOwner,
  tabs: ReadonlyMap<string, unknown>,
  tabId: string
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return tabs.has(tabId)
  }
  return startedMainTerminalSurfaces(runtime)?.windowListsTab(tabId) ?? tabs.has(tabId)
}

type PaneClaim = {
  tabId?: string | null
  paneKey?: string | null
  surfaceRecordedAtGraphSequence?: number
}

/** A terminal record's update with no pane claim: main's layout answers for the pane (L80). */
export function withoutPaneClaim<State extends PaneClaim>(
  state: State
): Omit<State, keyof PaneClaim> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return state
  }
  const {
    tabId: _tabId,
    paneKey: _paneKey,
    surfaceRecordedAtGraphSequence: _stamp,
    ...rest
  } = state
  return rest
}

/** Whether main's layout still holds the pane; null before main has published its panes. */
export function mainLayoutHoldsPane(runtime: SurfacesOwner, paneKey: string): boolean | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const surfaces = startedMainTerminalSurfaces(runtime)
  const pane = parsePaneKey(paneKey)
  return surfaces && pane ? surfaces.paneOf(pane.tabId, pane.leafId) !== null : null
}

/** Whether another pane still holds an agent session: a terminal of it that has not exited, or no
 *  terminal at all, which switch-on holds only while main's layout still holds the pane. */
export function paneHoldsSession(
  runtime: SurfacesOwner,
  paneKey: string,
  panePtyIds: readonly string[],
  exited: (ptyId: string) => boolean
): boolean {
  if (panePtyIds.length > 0) {
    return panePtyIds.some((ptyId) => !exited(ptyId))
  }
  return !ORCA_LAYOUT_OWNER_IS_MAIN || mainLayoutHoldsPane(runtime, paneKey) !== false
}

/** Main-owned pane existence cannot prove process life; inventory/records decide. Paired-runtime workspaces retain window rules. */
export function mainDecidesLeafLiveness(runtime: SurfacesOwner, worktreeId: string): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && mainListsEveryPane(runtime, worktreeId)
}

/** Whether main lists the workspace's panes, so terminal.list shows every saved one. */
export function mainListsEveryPane(runtime: SurfacesOwner, worktreeId: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  return startedMainTerminalSurfaces(runtime)?.ownsWorkspace(worktreeId) === true
}

/** Include all main-bound terminals in worktree stops, even saved SSH ids not yet re-registered after restart. */
export function withMainBoundLeaves(
  runtime: SurfacesOwner,
  leaves: Iterable<{ worktreeId: string; ptyId: string | null }>
): { worktreeId: string; ptyId: string | null }[] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return [...leaves]
  }
  return [...leaves, ...(startedMainTerminalSurfaces(runtime)?.boundLeaves() ?? [])]
}

export function collectRuntimeBrowserPageIds(args: {
  worktreeId: string
  registryPages: readonly { browserPageId: string }[]
  backend: { ownsTab(pageId: string): boolean } | null | undefined
  bridgeTabs: ReadonlyMap<string, unknown> | undefined
  unstartedServeTabs: readonly { browserPageId: string }[]
}): ReadonlySet<string> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return new Set()
  }
  const ids = new Set(args.registryPages.map((page) => page.browserPageId))
  if (args.backend) {
    for (const pageId of args.bridgeTabs?.keys() ?? []) {
      if (args.backend.ownsTab(pageId)) {
        ids.add(pageId)
      }
    }
    for (const tab of args.unstartedServeTabs) {
      ids.add(tab.browserPageId)
    }
  }
  return ids
}
