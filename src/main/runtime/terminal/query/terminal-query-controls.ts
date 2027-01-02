import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import { LazyRuntimeTerminalList } from '../../construction/lazy-runtime-terminal-io'
import { RuntimeKittyFileReader } from '../../files/paths/runtime-kitty-file-reader'
import { LocalTerminalCensus } from '../../session-tabs/inventory/local-terminal-census'
import { RestoredTerminalPlacement } from '../../workspaces/persisted-surfaces/restored-terminal-placement'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { ActiveTerminalLookup } from '../focus/active-terminal-lookup'
import { TerminalFocus } from '../focus/terminal-focus'
import { RuntimeClientScrollback } from '../output/runtime-client-scrollback'
import { TerminalReads } from '../output/terminal-reads'
import { SavedPaneOutput } from '../recovery/saved-pane-output'
import { TerminalPaneRecovery } from '../recovery/terminal-pane-recovery'
import { RestoredHandlePanes } from '../surface/restored-handle-panes'
import { terminalPinLookupIdentity } from './terminal-pin-lookup'
import { TerminalNames } from '../title/terminal-names'
import { readPtyTerminal } from './pty-terminal-read'
import { resolveTerminalPane } from './resolve-terminal-pane'
import { DEFAULT_TERMINAL_LIST_LIMIT } from './terminal-list-limit'
import type { TerminalQueriesDeps } from './terminal-queries-contract'
import type { TerminalSummaries } from './terminal-summaries'

export type TerminalQueryControls = ReturnType<typeof createTerminalQueryControls>

/** The readers behind `TerminalQueriesPart`, each answering one kind of question about terminals. */
export function createTerminalQueryControls(
  deps: TerminalQueriesDeps,
  summaries: TerminalSummaries
) {
  const { mainSurfaces, window, host, orchestration, records, catalog, ptyHost, sessions } = deps
  const { screens, layout, tabs, restoredPanes, launches, resume, registry } = deps

  const terminalList = new LazyRuntimeTerminalList({
    getGraphEpoch: () => (window.graphStatus === 'ready' ? window.rendererGraphEpoch : null),
    assertGraphEpoch: (epoch) => window.graphAuthority.assertStableReady(epoch),
    getExplicitWorktreeId: (selector) => catalog.getExplicitSessionWorktreeIdSelector(selector),
    getResolvedCache: () => catalog.resolvedWorktrees.peek(),
    buildWorktreeFromId: (worktreeId) => catalog.worktreeCatalog.fromId(worktreeId),
    resolveWorktree: (selector) => catalog.resolveWorkspaceSelector(selector),
    listKnownWorktrees: (worktreeId, target) =>
      catalog.worktreeCatalog.knownForTarget(worktreeId, target),
    getWorktreeMap: () => catalog.getResolvedWorktreeMap(),
    refreshPtys: (worktrees, targetId) =>
      registry().refreshRecordsWithInventory(worktrees, targetId),
    getPtys: () => records.ptysById.values(),
    getLeaves: () => records.leaves.values(),
    buildLeafSummary: (...args) => summaries.ofLeaf(...args),
    buildPtySummary: (...args) => summaries.ofPty(...args),
    alternateScreenGridPreview: (ptyId, preview) =>
      screens.terminalScreens.alternateScreenGridPreview(ptyId, preview),
    getSnapshots: () => tabs.mobileSessionTabsByWorktree,
    getTabTitle: (tabId) => records.windowTabs.get(tabId)?.title ?? null,
    isTabPinned: (terminal) => {
      const pty = terminal.ptyId ? records.ptysById.get(terminal.ptyId) : null
      const recorded = pty ? records.paneOfPty(pty) : null
      const { worktreeId, tabId } = terminalPinLookupIdentity(
        terminal,
        pty?.worktreeId,
        recorded?.tabId
      )
      return sessions.sessionHostIdsOfTab(worktreeId, tabId).some((hostId) =>
        isTerminalTabPinnedInSession(host.store?.getWorkspaceSession(hostId), {
          worktreeId,
          tabId
        })
      )
    },
    getTopologyRevision: (worktreeId) => records.getTerminalTopologyRevision(worktreeId),
    buildHostScope: (...args) => records.terminalHostScope.build(...args),
    isSleptAgentLeaf: (leaf) => resume().sleptAgents.isSlept(leaf),
    unmountedSleptAgents: (worktreeId, handles) =>
      resume().sleptAgents.listUnmounted(worktreeId, handles),
    listsEveryPane: (id) => mainSurfaces.ownsWorkspace(id)
  })

  const restoredTerminals = new RestoredTerminalPlacement({
    getStore: () => host.store,
    terminals: records.terminalIdentity,
    paneOf: (pty) => records.paneOfPty(pty),
    keepsLocalTerminals: () => host.inputs.canRecoverPersistentLocalPtys(),
    awaitLocalProviderStartup: () => ptyHost.ptyController?.awaitLocalPtyProviderStartup?.(),
    refreshInventory: () => ptyHost.refreshEveryWorkspaceInventory(),
    isStillBinding: (pty) =>
      ptyHost.closingPtys.isClosing(pty.ptyId, pty.incarnationId) ||
      ptyHost.ptyRegistrationClaims.isPending(pty.ptyId) ||
      ptyHost.terminalLeases.hasActiveSpawns(pty.worktreeId),
    applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
    setPaneSleeping: (paneKey, sleeping) =>
      sleeping
        ? records.paneStarts.noteSleeping(paneKey)
        : records.paneStarts.clearSleeping(paneKey)
  })

  const localTerminalCensus = new LocalTerminalCensus(tabs.sessionTabsInventoryPublication, {
    hasPtyController: () => Boolean(ptyHost.ptyController),
    getPtyControllerGeneration: () => ptyHost.ptyControllerGeneration,
    listResolvedWorktrees: () => catalog.listResolvedWorktrees(),
    refreshLocalPtyRecords: (worktrees) =>
      registry().refreshRecordsWithInventory(worktrees, null, undefined, null, false, {
        includeForegroundProcessEvidence: false,
        refreshForegroundAgents: false,
        supersedesPendingListings: false
      })
  })

  const kittyFiles = new RuntimeKittyFileReader({
    resolveLiveLeafForHandle: (handle) => records.resolveLiveLeafForHandle(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getWslDistro: (ptyId) => ptyHost.wslDistroOf(ptyId),
    resolveWorkspaceSelector: (selector) => catalog.resolveWorkspaceSelector(selector),
    fileRead: (ptyId, request, result) =>
      screens.headlessTerminals.get(ptyId)?.placeholderImages.fileRead(request, result)
  })

  const activeTerminal = new ActiveTerminalLookup(
    {
      snapshots: tabs.mobileSessionTabsByWorktree,
      getProjectionHost: () => tabs.getMobileSessionProjectionHost(),
      readHostSession: () => host.store?.getWorkspaceSession(),
      resolveWorkspace: (selector) => catalog.resolveWorkspaceSelector(selector),
      isGraphReady: () => window.graphStatus === 'ready',
      assertGraphReady: () => window.graphAuthority.assertReady(),
      readSessionTabs: async (worktreeId) => {
        const options = { includeAgentSenders: false }
        return worktreeId
          ? [await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, options)]
          : tabs.sessionTabsInventory.listAll(undefined, options)
      },
      listTerminals: async (selector) =>
        terminalList.list(selector, DEFAULT_TERMINAL_LIST_LIMIT, { includeVisualLayouts: false })
    },
    records.terminalIdentity,
    records.terminalHandles
  )

  const terminalReads = new TerminalReads(
    {
      getOrchestrationDb: () => orchestration.openedDb,
      sleptAgentHandle: (handle) => resume().sleptAgents.find(handle),
      getLivePtyForHandle: (handle) => records.getLivePtyForHandle(handle),
      getLiveLeafForHandle: (handle) => records.getLiveLeafForHandle(handle),
      assertHandleTargetsPty: (handle, ptyId) =>
        records.assertLiveTerminalHandleTargetsPty(handle, ptyId),
      readPty: readPtyTerminal
    },
    screens.paintedReads,
    screens.terminalScreens,
    new SavedPaneOutput({
      storedPaneBinding: (leaf) => restoredPanes().storedPaneBinding(leaf),
      getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      getStore: () => host.store
    })
  )

  const restoredHandlePanes = new RestoredHandlePanes({
    wakeSleptAgentHandle: (handle, bounds) => resume().wakeSleptAgentHandle(handle, bounds),
    ensurePaneStarted: (pane) => restoredPanes().ensureRestoredPaneStarted(pane),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    issuePtyHandle: (pty) => records.issuePtyHandle(pty),
    hasLivePty: (handle) => Boolean(records.getLivePtyForHandle(handle)),
    getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle).leaf,
    mainShowsWorkspace: (worktreeId) => mainSurfaces.ownsWorkspace(worktreeId),
    isHeldByRemoval: ({ worktreeId, tabId, leafId }) =>
      sessions.isRemovingTabWorkspace(worktreeId, tabId) &&
      !restoredPanes().paneStarter().hasLiveOrPendingStart(worktreeId, makePaneKey(tabId, leafId))
  })

  const terminalPaneRecovery = new TerminalPaneRecovery({
    getPaneKeyForHandle: (handle) => records.getPaneKeyForTerminalHandle(handle),
    getHandleRecord: (handle) => records.handles.get(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getWorktreeIdForHandle: (handle) => records.getTerminalWorktreeIdForHandle(handle),
    getPtyForPane: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    resolvePane: (paneKey, worktreeId) => resolveTerminalPane(deps, paneKey, worktreeId),
    getRecentExpiredSshLease: (...lease) => ptyHost.expiredSshPaneLeases.find(...lease),
    getPtyLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
    createTerminal: (selector, options) => launches().createTerminal(selector, options)
  })

  const terminalFocus = new TerminalFocus({
    getLivePtyForHandle: (handle) => records.getLivePtyForHandle(handle),
    getLiveLeafForHandle: (handle) => records.getLiveLeafForHandle(handle),
    assertGraphReady: () => window.graphAuthority.assertReady(),
    paneOfPty: (pty) => records.paneOfPty(pty),
    tabWorkspaceOf: (pty) => records.tabWorkspaceOf(pty),
    titleOf: (pty) =>
      records.getPtyManualTitle(pty) ??
      getLatestPtyTitle(records.terminalTitles.ptyDisplayRecord(pty)),
    getNotifier: () => window.notifier
  })

  const terminalNames = new TerminalNames(
    {
      getNotifier: () => window.notifier,
      getLeaves: () => records.leaves,
      getLivePtyForHandle: (handle) => records.getLivePtyForHandle(handle),
      getLiveLeafForHandle: (handle) => records.getLiveLeafForHandle(handle),
      assertGraphReady: () => window.graphAuthority.assertReady(),
      hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
      paneOfPty: (pty) => records.paneOfPty(pty),
      touchMobileSessionSnapshotsForPty: (ptyId) => tabs.touchMobileSessionSnapshotsForPty(ptyId)
    },
    tabs.mainLayoutRenames,
    tabs.savedHeadlessTabs,
    tabs.publishedHeadlessTabs
  )

  const clientScrollback = new RuntimeClientScrollback({
    getStore: () => host.store,
    resolveWorkspaceSelector: (selector) => catalog.resolveWorkspaceSelector(selector),
    getWorkspaceSession: (worktreeId) => sessions.workspaceSessions.get(worktreeId)
  })

  return {
    terminalList,
    restoredTerminals,
    localTerminalCensus,
    kittyFiles,
    activeTerminal,
    terminalReads,
    restoredHandlePanes,
    terminalPaneRecovery,
    terminalFocus,
    terminalNames,
    clientScrollback
  }
}
