import type { AgentLaunchControls } from './agent-launch-controls'
import { FailedStartPanes } from './failed-start-panes'
import { MainPaneSplits } from './main-pane-splits'
import { createDesktopTerminal } from './create-desktop-terminal'
import { PtyTerminalSplits } from './pty-terminal-splits'
import type { SavedTerminalLaunchResults } from './saved-terminal-launch-results'
import { SpawnedTerminals } from './spawned-terminals'
import { TerminalCreation } from './terminal-creation'
import { TerminalLaunchRecords } from './terminal-launch-records'
import type { TerminalLaunches, TerminalLaunchesDeps } from './terminal-launches-contract'
import { TerminalSpawnInputs } from './terminal-spawn-inputs'
import { TerminalSplits } from './terminal-splits'
import type { TerminalStarts } from './terminal-starts'
import { WindowTabStarts } from './window-tab-starts'

export type TerminalStartControls = ReturnType<typeof createTerminalStartControls>

/** The controllers that put a new terminal in a tab, a split, or a pane whose start failed. */
export function createTerminalStartControls(
  deps: TerminalLaunchesDeps,
  {
    createTerminal,
    agentLaunches,
    savedLaunchResults,
    workspacesAwaitingAgentTab
  }: {
    createTerminal: TerminalLaunches['createTerminal']
    agentLaunches: AgentLaunchControls
    savedLaunchResults: SavedTerminalLaunchResults
    workspacesAwaitingAgentTab: Set<string>
  }
) {
  const { window, host, orchestration, records, catalog, ptyHost, sessions } = deps
  const { agents, layout, tabs, restoredPanes, startupPrompts, resume, registry } = deps

  const resolveLaunchScope: typeof catalog.resolveTerminalWorkspaceLaunchScope = (...args) =>
    catalog.resolveTerminalWorkspaceLaunchScope(...args)
  const getWorkspaceSession = (worktreeId: string) =>
    sessions.getWorkspaceSessionForWorktree(worktreeId)
  const getSessionHostIdsForTab = (worktreeId: string, tabId: string) =>
    sessions.sessionHostIdsOfTab(worktreeId, tabId)
  const applyLayoutCommand: typeof layout.applyLayoutCommand = (command) =>
    layout.applyLayoutCommand(command)

  const spawnedTerminals = new SpawnedTerminals({
    registerHandle: (ptyId, handle) => records.registerPreAllocatedHandleForPty(ptyId, handle),
    prepareExecutionContext: (ptyId, wslDistro) =>
      ptyHost.ptyExecutionContexts.prepare(ptyId, wslDistro),
    registerPty: (...pty) => registry().registerPty(...pty),
    getOrCreateRecord: (ptyId) => registry().ensurePtyRecord(ptyId),
    issueHandle: (pty) => records.issuePtyHandle(pty),
    assertRegistrationAllowed: (result) =>
      ptyHost.ptyRegistrationClaims.assertCreatedAllowed(result),
    getPty: (ptyId) => records.ptysById.get(ptyId)
  })

  const starts: TerminalStarts = {
    inputs: new TerminalSpawnInputs(
      {
        getWorkspaceSession,
        getAuthoritativeWindowId: () => window.authoritativeWindowId,
        getGroupGridSizes: () => window.terminalGroupGridSizes,
        getSingleGroupGridSize: () => window.singleGroupWorkspaceGridSize,
        readAgentHookEnv: () => host.inputs.buildAgentHookPtyEnv?.(),
        readHostAccountEnv: () => host.accounts.hostLaunchEnvFor(null)
      },
      window.graphAuthority.publishers
    ),
    launches: agentLaunches.preparation,
    paneStarts: records.paneStarts,
    spawned: spawnedTerminals,
    launchRecords: new TerminalLaunchRecords(
      {
        nextTitleSequence: () => records.nextTitleObservationSequence(),
        lastCommandFinishSequence: (ptyId) => records.lastCommandFinishSequence(ptyId),
        setManagementTitle: (...args) => agents.setPtyManagementTitleFromObservedTitle(...args),
        getSavedResult: (ptyId) => savedLaunchResults.get(ptyId),
        saveResult: (ptyId, result) => savedLaunchResults.remember(ptyId, result)
      },
      records.terminalIdentity,
      ptyHost.daemonLaunchNotes
    ),
    identity: records.terminalIdentity,
    sessionTabs: tabs.ptyBackedSessionTabs
  }

  const terminalCreation = new TerminalCreation(
    {
      getPtyController: () => ptyHost.ptyController,
      getStore: () => host.store,
      resolveLaunchScope,
      getWorkspaceSession,
      getShownGroupId: (list) =>
        tabs.editorOpenGroupFor(list) ?? tabs.mobileSessionTabsByWorktree.get(list)?.activeGroupId,
      handleForPaneSpawn: (paneKey) =>
        resume().sleptAgents.handleForSpawn(paneKey) ?? records.terminalHandles.create(),
      getWindowNotifier: (worktreeId) => window.windowNotifierFor(worktreeId),
      isTabWindowStarting: (worktreeId, tabId) =>
        window.windowOwnership.isTabWindowStarting(
          catalog.resolveWorkspaceIdentity(worktreeId),
          tabId
        ),
      createInWindow: (opts, presentation) =>
        createDesktopTerminal(
          {
            window,
            catalog,
            records,
            launches: agentLaunches.preparation,
            spawned: spawnedTerminals
          },
          opts,
          presentation
        )
    },
    {
      ...starts,
      agentTeams: orchestration.claudeAgentTeams,
      agentLaunches: agentLaunches.agentTerminalLaunches,
      workspacesAwaitingAgentTab
    }
  )

  const failedStartPanes = new FailedStartPanes(
    { resolveLaunchScope, applyLayoutCommand },
    terminalCreation,
    records.paneStarts
  )

  const windowTabStarts = new WindowTabStarts(
    {
      getStore: () => host.store,
      getNotifier: () => window.notifier,
      getSessionHostIdsForTab,
      applyLayoutCommand,
      createTerminal,
      startPaneWith: (...args) => restoredPanes.startPaneWith(...args),
      pasteStartupDraft: (...args) => startupPrompts.pasteStartupDraftWhenReady(...args)
    },
    records.paneStarts
  )

  const mainPaneSplits = new MainPaneSplits(
    {
      getPtyController: () => ptyHost.ptyController,
      getStore: () => host.store,
      resolveLaunchScope,
      createHandle: () => records.createPreAllocatedTerminalHandle(),
      getWorkspaceSession,
      getSessionHostIdsForTab,
      applyLayoutCommand
    },
    starts
  )

  const ptyTerminalSplits = new PtyTerminalSplits(
    {
      getPtyController: () => ptyHost.ptyController,
      getStore: () => host.store,
      getNotifier: () => window.notifier,
      resolveLaunchScope,
      createHandle: () => records.createPreAllocatedTerminalHandle(),
      paneOfPty: (pty) => records.paneOfPty(pty),
      watchLaunchComposer: (ptyId, agent) => startupPrompts.watchLaunchComposer(ptyId, agent)
    },
    {
      ...starts,
      splitSources: tabs.terminalSplitSources,
      pairedRendererTerminals: tabs.pairedRendererTerminals
    }
  )

  const terminalSplits = new TerminalSplits(
    {
      getLivePty: (handle) => records.getLivePtyForHandle(handle),
      getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle),
      assertGraphReady: () => window.graphAuthority.assertReady(),
      resolveLaunchScope,
      getWorkspaceSession,
      getNotifier: () => window.notifier
    },
    mainPaneSplits,
    ptyTerminalSplits,
    agentLaunches.preparation,
    records.paneWaits
  )

  return { spawnedTerminals, failedStartPanes, windowTabStarts, mainPaneSplits, terminalSplits }
}
