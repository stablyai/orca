import { WorkspaceAgentSessionResume } from '../../session-lifecycle/projection/resume-agent-session-in-workspace'
import { MobileTerminalCreateRuns } from './mobile-terminal-create-runs'
import { MobileTerminalCreates } from './mobile-terminal-creates'
import type { MobileTerminalsDeps } from './mobile-terminals-contract'
import { OwnedMobileTerminals } from './owned-mobile-terminals'

export type MobileTerminalControls = ReturnType<typeof createMobileTerminalControls>

/** The controllers behind `MobileTerminalsPart`: a client's request, the run that picks who creates it, and main's own creation. */
export function createMobileTerminalControls(deps: MobileTerminalsDeps) {
  const { mainSurfaces, window, host, records, catalog, ptyHost, sessions } = deps
  const { tabs, tabEdits, chats, launches, resume, registry, queries } = deps

  const ownedMobileTerminals = new OwnedMobileTerminals(
    {
      resolveLaunchScope: (...args) => catalog.resolveTerminalWorkspaceLaunchScope(...args),
      createTerminal: (selector, opts) => launches.createTerminal(selector, opts),
      dedupeCreate: (...args) => launches.dedupeTerminalCreate(...args),
      getLivePty: (handle) => records.getLivePtyForHandle(handle),
      registerPty: (...pty) => registry().registerPty(...pty),
      paneOfPty: (pty) => records.paneOfPty(pty),
      getManualTitle: (pty) => records.getPtyManualTitle(pty),
      getOrphanStopHost: () => ({
        mainSurfaces,
        ptysById: records.ptysById,
        ptyController: ptyHost.ptyController,
        getLeavesForPty: (ptyId) => records.getLeavesForPty(ptyId),
        isPtyStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
        markPtyStopRequested: (ptyId) => ptyHost.markPtyStopRequested(ptyId),
        clearPtyStopRequest: (ptyId) => ptyHost.clearPtyStopRequest(ptyId)
      })
    },
    {
      mainStoresLayout: () => Boolean(host.store?.applyLayoutCommand),
      getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
      storeSnapshot: (worktreeId, snapshot) =>
        tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
      publish: (stored) => {
        const result = tabs.toMobileSessionTabsResult(stored)
        const { sessionTabsPublication } = tabs
        sessionTabsPublication.createDelivery()(result, sessionTabsPublication.nextSequence())
        return result
      },
      getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId)
    },
    tabEdits.headlessTerminalActivation,
    tabs.savedHeadlessTabs
  )

  const workspaceAgentSessionResume = new WorkspaceAgentSessionResume({
    claims: resume.agentSessionResumeClaims,
    resolveLaunchScope: (selector) =>
      catalog.resolveTerminalWorkspaceLaunchScope(selector, undefined, { wslUserAct: true }),
    isLiveInAnotherPane: (session, paneKey) =>
      resume.providerSessionHolders.isLiveInAnotherPane(session, paneKey),
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    isPaneOwnedRecord: (record) => resume.paneOwnedResume.ownsRecord(record),
    resolveResumeCommand: (workspace, record) =>
      launches.resolveMobileSessionResumeCommand(workspace, record),
    claimSleepRecord: (worktreeId, record) =>
      resume.paneOwnedResume.claimSleepRecord(worktreeId, record),
    createTerminal: (worktreeId, launch) => {
      // Seed saved tabs before create publishes onto the workspace snapshot.
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
      return ownedMobileTerminals.create(worktreeId, false, undefined, launch)
    }
  })

  const mobileTerminalCreateRuns = new MobileTerminalCreateRuns(
    {
      getStore: () => host.store,
      getNotifier: () => window.notifier,
      captureReadyGraphEpoch: () => window.graphAuthority.captureReadyEpoch(),
      assertStableReadyGraph: (epoch) => window.graphAuthority.assertStableReady(epoch),
      resolveLaunchScope: (...args) => catalog.resolveTerminalWorkspaceLaunchScope(...args),
      hydrateTabList: (worktreeId) =>
        tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId),
      getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
      getAvailableWindowId: () => window.graphAuthority.liveWindowId(),
      renameTerminal: (handle, title) => queries().renameTerminal(handle, title)
    },
    {
      commands: launches.mobileTerminalCommands,
      chatForks: chats.mobileChatForks,
      ownedTerminals: ownedMobileTerminals,
      surfaces: tabs.mobileTerminalSurfaces,
      rescue: tabs.rendererTerminalRescue,
      tabMoves: tabs.mainLayoutTabMoves,
      pendingCreates: tabs.pendingTerminalCreates
    }
  )

  const mobileTerminalCreates = new MobileTerminalCreates(
    {
      getStore: () => host.store,
      getExplicitWorktreeId: (selector) => catalog.getExplicitSessionWorktreeIdSelector(selector),
      resolveWorkspace: (selector) => catalog.resolveWorkspaceSelector(selector),
      listTabs: (worktreeId) =>
        tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        }),
      getLivePty: (handle) => records.getLivePtyForHandle(handle),
      paneOfPty: (pty) => records.paneOfPty(pty)
    },
    mobileTerminalCreateRuns,
    tabEdits.clientTabNavigation
  )

  return { ownedMobileTerminals, workspaceAgentSessionResume, mobileTerminalCreates }
}
