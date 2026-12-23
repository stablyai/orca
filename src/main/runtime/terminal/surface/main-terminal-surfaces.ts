// Publish main-owned workspace panes from Store layout changes, even without a window graph.

import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { notifyWindowOwnershipResumed } from '../../window-ownership/window-ownership-resume'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import { mainPtysForPane } from './pty-pane-query'
import type { MainTerminalSurfaces } from './terminal-surface-index'

/** The runtime a publisher belongs to; any runtime instance, held weakly. */
export type SurfacesOwner = WeakKey

const byRuntime = new WeakMap<SurfacesOwner, MainSurfacePublisher>()

/** The runtime's publisher of main's panes, made on its first graph. */
export function mainTerminalSurfaces(
  runtime: SurfacesOwner,
  host: () => MainTerminalSurfacesHost
): MainSurfacePublisher {
  let state = byRuntime.get(runtime)
  if (!state) {
    state = new MainSurfacePublisher(host())
    byRuntime.set(runtime, state)
  }
  return state
}

/** The runtime's publisher when it has installed a graph; null before that. */
export function startedMainTerminalSurfaces(runtime: SurfacesOwner): MainSurfacePublisher | null {
  const state = byRuntime.get(runtime)
  return state?.started ? state : null
}

/** Re-arm one reconcile on the runtime's layout stream and surface publisher if quit was aborted. */
export function resumeQuitAbortedRuntimeProjection(
  runtime: SurfacesOwner,
  stream: { resumeAfterQuitAborted(): void },
  restoreHeadlessGraph: () => void
): void {
  notifyWindowOwnershipResumed(runtime)
  stream.resumeAfterQuitAborted()

  byRuntime.get(runtime)?.resumeAfterQuitAborted()

  restoreHeadlessGraph()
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
  const publisher = byRuntime.get(runtime)
  return publisher ? mainPtysForPane(publisher.surfaces(), paneKey) : null
}

/** A terminal registered: routing may move, so the index re-reads it even before any graph. */
export function mainTerminalRegistered(
  runtime: SurfacesOwner,
  ptyId: string,
  worktreeId?: string
): void {
  byRuntime.get(runtime)?.terminalRegistered(ptyId, worktreeId)
}

/** Main graphs include headless panes; graph membership alone no longer proves the window lists a tab. */
export function windowListsTab(
  runtime: SurfacesOwner,
  tabs: ReadonlyMap<string, unknown>,
  tabId: string
): boolean {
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
  return mainLayoutHoldsPane(runtime, paneKey) !== false
}

/** Main-owned pane existence cannot prove process life; inventory/records decide. Paired-runtime workspaces retain window rules. */
export function mainDecidesLeafLiveness(runtime: SurfacesOwner, worktreeId: string): boolean {
  return mainListsEveryPane(runtime, worktreeId)
}

/** Whether main lists the workspace's panes, so terminal.list shows every saved one. */
export function mainListsEveryPane(runtime: SurfacesOwner, worktreeId: string): boolean {
  return startedMainTerminalSurfaces(runtime)?.ownsWorkspace(worktreeId) === true
}

/** Include all main-bound terminals in worktree stops, even saved SSH ids not yet re-registered after restart. */
export function withMainBoundLeaves(
  runtime: SurfacesOwner,
  leaves: Iterable<{ worktreeId: string; ptyId: string | null }>
): { worktreeId: string; ptyId: string | null }[] {
  return [...leaves, ...(startedMainTerminalSurfaces(runtime)?.boundLeaves() ?? [])]
}

export function collectRuntimeBrowserPageIds(args: {
  worktreeId: string
  registryPages: readonly { browserPageId: string }[]
  backend: { ownsTab(pageId: string): boolean } | null | undefined
  bridge:
    | {
        getRegisteredTabs(worktreeId: string): ReadonlyMap<string, unknown>
        hasListedServerPopupPages?(worktreeId: string): boolean
        isListedServerPopupPage?(pageId: string): boolean
      }
    | null
    | undefined
  unstartedServeTabs: readonly { browserPageId: string }[]
  engineSessionTabs?: readonly { browserPageId?: string | null }[]
}): ReadonlySet<string> {
  const ids = new Set(args.registryPages.map((page) => page.browserPageId))
  if (args.backend || args.bridge?.hasListedServerPopupPages?.(args.worktreeId)) {
    for (const pageId of args.bridge?.getRegisteredTabs(args.worktreeId).keys() ?? []) {
      if (args.backend?.ownsTab(pageId) || args.bridge?.isListedServerPopupPage?.(pageId)) {
        ids.add(pageId)
      }
    }
    if (args.backend) {
      for (const tab of args.unstartedServeTabs) {
        ids.add(tab.browserPageId)
      }
    }
  }
  if (!args.backend) {
    for (const tab of args.engineSessionTabs ?? []) {
      if (tab.browserPageId) {
        ids.add(tab.browserPageId)
      }
    }
  }
  return ids
}
