import { OrcaRuntimeWithTerminalCreation } from './terminal-creation-runtime'
import {
  RuntimeMobileTerminalCommands,
  type MobileTerminalResumeCommand,
  type MobileTerminalCommandOptions,
  type MobileTerminalCommand
} from './mobile-terminal-startup'
import { MobileChatForkCreation } from './mobile-terminal-chat-fork-create'
import { TerminalSplitSources } from './terminal-split-sources'
import { RendererTerminalSerializer } from '../view/renderer-terminal-serializer'
import { HeadlessTerminalRecovery } from '../view/headless-terminal-recovery'
import { PairedRendererTerminals } from '../../session-tabs/restoration/paired-renderer-terminals'
import { RendererTerminalRescue } from '../../session-tabs/restoration/renderer-session-terminal-rescue'
import { MobileTerminalSurfaces } from '../view/mobile-terminal-surfaces'
import { PtyTabCloseSurfaces } from '../../session-tabs/terminal-retirement/pty-tab-close-surfaces'
import { TabTerminals } from '../focus/tab-terminals'
import { OwnedMobileTerminals } from './owned-mobile-terminals'
import { MobileTerminalCreateRuns } from './mobile-terminal-create-runs'
import { MobileTerminalCreates } from './mobile-terminal-creates'
import { listMobileTerminalShellChoices } from './mobile-terminal-shell-refusal'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimePtyTabCloseAuthority } from '../records/runtime-terminal-state-records'

/** The terminals paired clients see, open and close. */
export abstract class OrcaRuntimeWithMobileTerminals extends OrcaRuntimeWithTerminalCreation {
  private readonly mobileTerminalCommands = new RuntimeMobileTerminalCommands({
    getStore: () => this.store,
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent)
  })

  private readonly mobileChatForks = new MobileChatForkCreation({
    getStore: () => this.store,
    ensureStructuredAgentSessionHost: () => this.ensureStructuredAgentSessionHost(),
    prepareSessionResume: (args) => this.aiVault.prepare(args),
    assertStableReadyGraph: (graphEpoch) => this.graphAuthority.assertStableReady(graphEpoch),
    readMobileTabs: (list) => this.mobileSessionTabsByWorktree.get(list),
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent),
    getAvailableAuthoritativeWindowId: () => this.graphAuthority.liveWindowId(),
    getWorkspaceSession: (list) => this.getWorkspaceSessionForWorktree(list),
    createOwnedTerminal: (...args) => this.createRuntimeOwnedMobileSessionTerminal(...args),
    getLivePty: (handle) => this.getLivePtyForHandle(handle)?.pty,
    getNotifier: () => this.notifier
  })

  /** Public for the pane adoption a window's attach runs. */
  readonly terminalSplitSources = new TerminalSplitSources({
    getTab: (tabId) => this.tabs.get(tabId),
    getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getMobileSnapshots: () => this.mobileSessionTabsByWorktree
  })

  readonly rendererTerminalSerializer = new RendererTerminalSerializer({
    getHandleRecord: (handle) => this.handles.get(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getAvailableAuthoritativeWindowId: () => this.graphAuthority.liveWindowId(),
    getPtyController: () => this.ptyController
  })

  readonly headlessTerminalRecovery = new HeadlessTerminalRecovery({
    preferProviderSnapshot: (ptyId) => this.providerSnapshotPreferredPtys.add(ptyId),
    dispose: (ptyId) => this.headlessRetention.dispose(ptyId),
    seed: (ptyId, data, size, metadata) => this.seedHeadlessTerminal(ptyId, data, size, metadata),
    getTerminalSize: (ptyId) => this.getTerminalSize(ptyId),
    resize: (ptyId, cols, rows) => this.headlessModels.resize(ptyId, cols, rows),
    track: (ptyId, data, seq) => this.headlessLiveOutput.track(ptyId, data, seq),
    markHydrated: (ptyId) => this.headlessHydrationState.set(ptyId, 'done')
  })

  protected readonly pairedRendererTerminals = new PairedRendererTerminals({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOfPty: (pty) => this.paneOfPty(pty),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    publishTerminal: (worktreeId, pty, options) =>
      this.ptyBackedSessionTabs.publish(worktreeId, pty, options)
  })

  protected readonly rendererTerminalRescue = new RendererTerminalRescue({
    getPtys: () => this.ptysById,
    paneOfPty: (pty) => this.paneOfPty(pty),
    getPendingStartupCommand: (worktreeId, tabId) =>
      this.pendingMobileTerminalCreatesByKey.get(`${worktreeId}::${tabId}`)?.startupCommand,
    hasSpawnCommand: (ptyId) => this.terminalSpawnCommandsByPtyId.has(ptyId),
    noteSpawnCommand: (ptyId, command) => this.noteTerminalSpawnCommand(ptyId, command),
    getPtyController: () => this.ptyController
  })

  protected readonly mobileTerminalSurfaces = new MobileTerminalSurfaces(
    {
      getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      toTabsResult: (snapshot) => this.toMobileSessionTabsResult(snapshot),
      getPendingCreate: (worktreeId, tabId) =>
        this.pendingMobileTerminalCreatesByKey.get(`${worktreeId}::${tabId}`),
      paneOfPty: (pty) => this.paneOfPty(pty)
    },
    {
      graphSyncCallbacks: this.graphSyncCallbacks,
      rescue: this.rendererTerminalRescue,
      pairedRendererTerminals: this.pairedRendererTerminals,
      sessionTabs: this.ptyBackedSessionTabs
    }
  )

  private readonly ptyTabCloseSurfaces = new PtyTabCloseSurfaces(
    {
      getStore: () => this.store,
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
      getSessionHostIdsForTab: (worktreeId, tabId) =>
        this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId)
    },
    this.mobileTerminalSurfaces,
    this.terminalSplitSources
  )

  protected readonly tabTerminals = new TabTerminals({
    getPtys: () => this.ptysById,
    getLeaves: () => this.leaves,
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    captureTerminalPaneReader: () => this.captureTerminalPaneReader()
  })

  private readonly ownedMobileTerminals = new OwnedMobileTerminals(
    {
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      createTerminal: (selector, opts) => this.createTerminal(selector, opts),
      dedupeCreate: (...args) => this.dedupeTerminalCreate(...args),
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      registerPty: (...pty) => this.registerPty(...pty),
      paneOfPty: (pty) => this.paneOfPty(pty),
      getManualTitle: (pty) => this.getPtyManualTitle(pty),
      getOrphanStopHost: () => ({
        owner: this,
        ptysById: this.ptysById,
        ptyController: this.ptyController,
        getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
        isPtyStopRequested: (ptyId) => this.isPtyStopRequested(ptyId),
        markPtyStopRequested: (ptyId) => this.markPtyStopRequested(ptyId),
        clearPtyStopRequest: (ptyId) => this.clearPtyStopRequest(ptyId)
      })
    },
    {
      mainStoresLayout: () => Boolean(this.store?.applyLayoutCommand),
      getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      storeSnapshot: (worktreeId, snapshot) =>
        this.storeMobileSessionSnapshot(worktreeId, snapshot),
      publish: (stored) => {
        const result = this.toMobileSessionTabsResult(stored)
        this.sessionTabsPublication.createDelivery()(
          result,
          this.sessionTabsPublication.nextSequence()
        )
        return result
      },
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId)
    },
    this.headlessTerminalActivation,
    this.savedHeadlessTabs
  )

  private readonly mobileTerminalCreateRuns = new MobileTerminalCreateRuns(
    {
      getStore: () => this.store,
      getNotifier: () => this.notifier,
      captureReadyGraphEpoch: () => this.graphAuthority.captureReadyEpoch(),
      assertStableReadyGraph: (graphEpoch) => this.graphAuthority.assertStableReady(graphEpoch),
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      hydrateTabList: (worktreeId) =>
        this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId),
      getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      getAvailableWindowId: () => this.graphAuthority.liveWindowId(),
      renameTerminal: (handle, title) => this.renameTerminal(handle, title)
    },
    {
      commands: this.mobileTerminalCommands,
      chatForks: this.mobileChatForks,
      ownedTerminals: {
        create: (...args) => this.createRuntimeOwnedMobileSessionTerminal(...args)
      },
      surfaces: this.mobileTerminalSurfaces,
      rescue: this.rendererTerminalRescue,
      tabMoves: this.mainLayoutTabMoves,
      pendingCreates: this.pendingMobileTerminalCreatesByKey
    }
  )

  private readonly mobileTerminalCreates = new MobileTerminalCreates(
    {
      getStore: () => this.store,
      getExplicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
      resolveWorkspace: (selector) => this.resolveWorkspaceSelector(selector),
      listTabs: (worktreeId) =>
        this.getMobileSessionTabsForWorktree(worktreeId, undefined, { includeAgentSenders: false }),
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      paneOfPty: (pty) => this.paneOfPty(pty)
    },
    this.mobileTerminalCreateRuns,
    this.clientTabNavigation
  )

  createMobileSessionTerminal(...args: Parameters<MobileTerminalCreates['create']>) {
    return this.mobileTerminalCreates.create(...args)
  }

  /** The Windows shells a paired client may offer for a new terminal here; empty off Windows and over SSH. */
  async listMobileSessionTerminalShellChoices(worktreeSelector: string) {
    const settings = this.store?.getSettings()
    return listMobileTerminalShellChoices(this.store, settings, worktreeSelector, (selector) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, { readOnly: true })
    )
  }

  protected resolveMobileSessionResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: Parameters<RuntimeMobileTerminalCommands['resolveResume']>[1]
  ): MobileTerminalResumeCommand | null {
    return this.mobileTerminalCommands.resolveResume(workspace, record)
  }

  protected resolveMobileSessionTerminalCommand(
    workspace: TerminalWorkspaceLaunchScope,
    opts: MobileTerminalCommandOptions
  ): Promise<MobileTerminalCommand> {
    return this.mobileTerminalCommands.resolveLaunch(workspace, opts)
  }

  protected createRuntimeOwnedMobileSessionTerminal(
    ...args: Parameters<OwnedMobileTerminals['create']>
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    return this.ownedMobileTerminals.create(...args)
  }

  protected ensurePtyBackedMobileSurfaceForRendererTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null {
    return this.mobileTerminalSurfaces.publishPending(worktreeId, tabId)
  }

  protected resolvePtyTabCloseSurfaceAuthority(
    authority: RuntimePtyTabCloseAuthority
  ): ReturnType<PtyTabCloseSurfaces['resolve']> {
    return this.ptyTabCloseSurfaces.resolve(authority)
  }

  protected getPtyIdsForExplicitTabClose(worktreeId: string, tabId: string): string[] {
    return this.tabTerminals.ptyIdsOf(worktreeId, tabId)
  }
}
