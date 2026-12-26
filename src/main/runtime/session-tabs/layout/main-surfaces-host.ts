import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MainTerminalSurfacesHost } from '../../terminal/surface/main-terminal-surfaces-host'
import type { SessionTabListsDeps } from '../publication/session-tab-lists-contract'
import { fencedTabList, settleAndFenceTabList } from '../restoration/fenced-tab-list'

const MAIN_REPUBLISH = { includeAgentSenders: false, republishedByMain: true } as const

export type MainSurfacesHostDeps = Pick<
  SessionTabListsDeps,
  | 'mainSurfaces'
  | 'window'
  | 'host'
  | 'records'
  | 'ptyHost'
  | 'sessions'
  | 'browser'
  | 'layout'
  | 'startupPrompts'
  | 'graph'
>

/** The held tab lists as main's projection of its own layout reads and writes them. */
export type MainWrittenRows = Pick<
  MainTerminalSurfacesHost,
  'publicationEpoch' | 'keepsRuntimePage' | 'externalRowChanges' | 'replaceHeldRows'
> & {
  readonly held: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
}

/** What main's own panes and rows are built from. */
export function mainSurfacesHost(
  deps: MainSurfacesHostDeps,
  { held, ...rows }: MainWrittenRows
): MainTerminalSurfacesHost {
  const { window, host, browser } = deps
  return {
    ...layoutReads(deps),
    ...terminalReads(deps),
    ...graphPublication(deps),
    ...rows,
    heldRows: () => held,
    fenceRows: (next) => settleAndFenceTabList(deps, next),
    fenceRowsReadOnly: (next) => fencedTabList(deps, next),
    viewOf: (worktreeId) =>
      window.graphAuthority.publishers.views.viewOf(
        worktreeId,
        window.graphAuthority.hasHostWindow()
      ),
    worktreeInstanceId: (worktreeId) => host.store?.getWorktreeMeta?.(worktreeId)?.instanceId,
    runtimePageIds: (worktreeId) => browser.runtimeBrowserPageIds(worktreeId),
    livePage: (row) => browser.readBrowserTabLiveRow(row.browserWorkspaceId, row.browserPageId),
    isQuitting: () => window.isFrozenForQuit()
  }
}

function layoutReads({ host, layout, sessions }: MainSurfacesHostDeps) {
  return {
    store: () => host.store,
    reads: () => layout.workspaceLayoutReads,
    homeHostId: (key) => sessions.findSessionHostId(key),
    routeListingToken: () => sessions.getTwinRepoRouteListingToken(),
    isExcludedPartition: (hostId) => sessions.isLayoutPartitionExcluded(hostId)
  } satisfies Partial<MainTerminalSurfacesHost>
}

function terminalReads({ window, records, ptyHost }: MainSurfacesHostDeps) {
  return {
    registered: (ptyId) => records.ptysById.get(ptyId) ?? null,
    exited: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited',
    onPtyStateChanged: (listener) => records.terminalIdentity.handleTouches.listenPty(listener),
    isLeafBoundToPty: (tabId, leafId, ptyId) => {
      const leaf = records.leaves.get(records.getLeafKey(tabId, leafId))
      const writable = window.graphStatus === 'ready'
      return Boolean(leaf?.connected && leaf.ptyId === ptyId && leaf.writable === writable)
    },
    paneStartFact: (paneKey, binding) => records.paneStarts.startStatuses.get(paneKey, binding)
  } satisfies Partial<MainTerminalSurfacesHost>
}

function graphPublication({ window, graph }: MainSurfacesHostDeps) {
  return {
    readyGraphPublisher: () =>
      window.graphStatus === 'ready' ? window.authoritativeWindowId : null,
    publish: (publisher, next) => {
      try {
        graph().installWindowGraph(publisher, next, MAIN_REPUBLISH)
      } catch (error) {
        // As when this ran as an unawaited sync: a refused install is reported, not thrown into the writer.
        void Promise.reject(error)
      }
    }
  } satisfies Partial<MainTerminalSurfacesHost>
}
