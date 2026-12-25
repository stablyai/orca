import { OrcaRuntimeWithResolveWorktreeRemovalTarget } from '../../workspaces/workspace-removal-target'
import { RemoteTerminalCreates } from './remote-terminal-creates'
import { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import { RuntimeAgentSessionCreation } from '../../session-construction/agent-session/runtime-agent-session-creation'
import { RuntimeAgentSessionResumption } from '../../session-construction/agent-session/runtime-agent-session-resumption'
import { TerminalSpawnInputs } from './terminal-spawn-inputs'
import { SpawnedTerminals } from './spawned-terminals'
import { AgentTerminalLaunches } from './agent-terminal-launches'
import { TerminalLaunchRecords } from './terminal-launch-records'
import { TerminalCreation } from './terminal-creation'
import { createDesktopTerminal } from './orca-runtime-create-terminal-desktop'
import { FailedStartPanes } from './failed-start-panes'
import { WindowTabStarts, type WindowTabStartArgs } from './window-tab-starts'
import { LayoutCommandRuns } from '../layout/layout-command-runs'
import { WindowlessTerminalActivity } from '../stop/windowless-terminal-activity'
import { TerminalPaneWaits } from '../view/terminal-pane-waits'
import { captureDesktopBrowserBridgeRequesterPin } from '../../desktop-browser-bridge/desktop-browser-bridge-requester'
import { isRestoreSpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import { storedPaneResumeRecordIn } from '../../session-lifecycle/projection/stored-pane-binding'
import type { TerminalStartParts } from './terminal-start-parts'
import type { WindowLayoutCommand, LayoutCommandRunOptions } from '../layout/runtime-layout-apply'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type {
  RuntimeCreateAgentSessionRequest,
  RuntimeAgentSessionRpcCaller,
  RuntimeCreateAgentSessionResult,
  RuntimeEnsureAgentSessionRequest,
  RuntimeEnsureAgentSessionResult
} from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { WorktreeCreateDedupeOptions } from '../../workspaces/creation/worktree-create-idempotency'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PaneStartFact } from '../surface/pane-start-statuses'

/** Every way main starts a terminal, and the parts a new one shares with splits and paired clients. */
export abstract class OrcaRuntimeWithTerminalCreation extends OrcaRuntimeWithResolveWorktreeRemovalTarget {
  protected abstract assertBotTerminalBudgetAllowed(workspaceId: string): Promise<void>
  protected abstract beginBotTerminalBudgetWork(
    workspaceId: string,
    sourceId: string,
    inherited?: readonly string[]
  ): Promise<() => Promise<void>>

  private readonly remoteTerminalCreates = new RemoteTerminalCreates({
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    getPtyController: () => this.ptyController,
    adoptTerminalHandle: (ptyId, handle) => this.providerTerminalHandles.adopt(ptyId, handle),
    recordPty: (ptyId, worktreeId, fields) => this.recordPtyWorktree(ptyId, worktreeId, fields),
    issueHandle: (pty) => this.issuePtyHandle(pty),
    reattach: (ptyId) => this.mainDaemonAttachments.reconcile(ptyId)
  })

  protected readonly agentLaunchPreparation = new RuntimeAgentLaunchPreparation({
    getStore: () => this.store,
    getRuntimeId: () => this.runtimeId,
    getAccounts: () => this.accounts,
    ensureStructuredAgentSessionHost: () => this.ensureStructuredAgentSessionHost(),
    assertBudgetAllowed: (workspaceId) => this.assertBotTerminalBudgetAllowed(workspaceId),
    beginBudgetWork: (...work) => this.beginBotTerminalBudgetWork(...work)
  })

  private readonly agentSessionCreation = new RuntimeAgentSessionCreation({
    getStore: () => this.store,
    getRuntimeId: () => this.runtimeId,
    getLocalProvider: () => this.getLocalProvider(),
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    resolveStartupCwd: (workspace, cwd) => resolveTerminalStartupCwd(workspace.path, cwd),
    createTerminal: (selector, options) => this.createTerminal(selector, options),
    reconcileTerminalCreate: (...args) => this.remoteTerminalCreates.reconcile(...args)
  })

  private readonly agentSessionResumption = new RuntimeAgentSessionResumption({
    getStore: () => this.store,
    getLocalProvider: () => this.getLocalProvider(),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    readProviderSessionRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey),
    resolveLaunchScope: (selector, options) =>
      this.resolveTerminalWorkspaceLaunchScope(selector, undefined, options),
    createClaim: (claim) => this.agentSessionClaimSigner.createClaim(claim),
    resolveAgentLaunchRuntime: (workspace, agent) =>
      this.resolveAgentLaunchRuntime(workspace, agent),
    createTerminal: (selector, options) => this.createTerminal(selector, options)
  })

  private readonly spawnInputs = new TerminalSpawnInputs(
    {
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getAuthoritativeWindowId: () => this.authoritativeWindowId,
      getGroupGridSizes: () => this.terminalGroupGridSizes,
      getSingleGroupGridSize: () => this.singleGroupWorkspaceGridSize,
      readAgentHookEnv: () => this.buildAgentHookPtyEnv?.(),
      readHostAccountEnv: () => this.accounts.hostLaunchEnvFor(null)
    },
    this.graphAuthority.publishers
  )

  private readonly spawnedTerminals = new SpawnedTerminals({
    registerHandle: (ptyId, handle) => this.registerPreAllocatedHandleForPty(ptyId, handle),
    prepareExecutionContext: (ptyId, wslDistro) =>
      this.preparePtyExecutionContext(ptyId, wslDistro),
    registerPty: (...pty) => this.registerPty(...pty),
    getOrCreateRecord: (ptyId) => this.getOrCreatePtyWorktreeRecord(ptyId),
    issueHandle: (pty) => this.issuePtyHandle(pty),
    assertRegistrationAllowed: (result) => this.ptyRegistrationClaims.assertCreatedAllowed(result),
    getPty: (ptyId) => this.ptysById.get(ptyId)
  })

  protected readonly terminalStarts: TerminalStartParts = {
    inputs: this.spawnInputs,
    launches: this.agentLaunchPreparation,
    paneStarts: this.paneStarts,
    spawned: this.spawnedTerminals,
    identity: this.terminalIdentity,
    sessionTabs: this.ptyBackedSessionTabs
  }

  private readonly agentTerminalLaunches = new AgentTerminalLaunches(
    {
      getStore: () => this.store,
      resolveWorktree: (selector) => this.resolveGitWorktreeSelector(selector),
      createTerminal: (...args) => this.createTerminal(...args),
      deliverStartupFollowup: (...args) => this.deliverStartupFollowup(...args)
    },
    this.terminalRunFacts
  )

  private readonly terminalCreation = new TerminalCreation(
    {
      getPtyController: () => this.ptyController,
      getStore: () => this.store,
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getShownGroupId: (list) =>
        this.editorOpenGroupFor(list) ?? this.mobileSessionTabsByWorktree.get(list)?.activeGroupId,
      handleForPaneSpawn: (paneKey) =>
        this.sleptAgents.handleForSpawn(paneKey) ?? this.terminalHandles.create(),
      getWindowNotifier: (worktreeId) => this.windowNotifierFor(worktreeId),
      createInWindow: (opts, presentation) => createDesktopTerminal(this, opts, presentation)
    },
    {
      ...this.terminalStarts,
      launchRecords: new TerminalLaunchRecords(
        {
          nextTitleSequence: () => this.nextTitleObservationSequence(),
          setManagementTitle: (...args) => this.setPtyManagementTitleFromObservedTitle(...args),
          getSavedResult: (ptyId) => this.getTerminalLaunchResult(ptyId),
          saveResult: (ptyId, result) => this.rememberSavedTerminalLaunchResult(ptyId, result)
        },
        this.terminalIdentity,
        this.daemonLaunchNotes
      ),
      agentTeams: this.claudeAgentTeams,
      agentLaunches: this.agentTerminalLaunches,
      workspacesAwaitingAgentTab: this.workspacesAwaitingAgentTab
    }
  )

  private readonly failedStartPanes = new FailedStartPanes(
    {
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      applyLayoutCommand: (command) => this.applyLayoutCommand(command)
    },
    this.terminalCreation,
    this.paneStarts
  )

  private readonly windowTabStarts = new WindowTabStarts(
    {
      getStore: () => this.store,
      getNotifier: () => this.notifier,
      getSessionHostIdsForTab: (worktreeId, tabId) =>
        this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId),
      applyLayoutCommand: (command) => this.applyLayoutCommand(command),
      createTerminal: (selector, opts) => this.createTerminal(selector, opts),
      startPaneWith: (...args) => this.startPaneWith(...args),
      pasteStartupDraft: (...args) => this.pasteStartupDraftWhenReady(...args)
    },
    this.paneStarts
  )

  private readonly layoutCommandRuns = new LayoutCommandRuns(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      isRemovingTabWorkspace: (worktreeId, tabId) => this.isRemovingTabWorkspace(worktreeId, tabId),
      getPaneStarter: () => this.paneStarter(),
      stopRequests: {
        has: (ptyId) => this.isPtyStopRequested(ptyId),
        mark: (ptyId) => this.markPtyStopRequested(ptyId)
      },
      stopTerminals: (command, ptyIds) => this.stopLayoutCommandTerminals(command, ptyIds),
      startPane: (command, pane) => this.startLayoutCommandPane(command, pane)
    },
    this.paneStarts
  )

  protected readonly terminalActivity = new WindowlessTerminalActivity({
    getStore: () => this.store,
    getAuthoritativeWindowId: () => this.authoritativeWindowId,
    getLivePty: (handle) => this.getLivePtyForHandle(handle),
    isOwnerPtyId: (ptyId) => this.isOwnerPtyId(ptyId),
    notifyFolderWorkspaceChanged: () => this.notifyFolderWorkspaceChanged(),
    invalidateResolvedWorktrees: () => this.invalidateResolvedWorktreeCache(),
    notifyWorktreesChanged: (repoId, options) => this.notifyWorktreesChanged(repoId, options)
  })

  readonly paneWaits = new TerminalPaneWaits(this.graphSyncCallbacks, {
    getLeaves: () => this.leaves.values(),
    getLeaf: (tabId, leafId) => this.leaves.get(this.getLeafKey(tabId, leafId)),
    issueHandle: (leaf) => this.issueHandle(leaf),
    resolveLeafForHandle: (handle) => this.resolveLeafForHandle(handle),
    getHandleRecord: (handle) => this.handles.get(handle)
  })

  async createTerminal(
    ...args: Parameters<FailedStartPanes['create']>
  ): Promise<RuntimeTerminalCreate> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this)
    const created = await this.failedStartPanes.create(...args)
    const opts = args[1]
    if (
      !created.isReattach &&
      opts?.resumeOrigin !== 'saved' &&
      !isRestoreSpawnIntent(opts?.spawnIntent)
    ) {
      pinBridge({ kind: 'terminal', id: created.handle })
    }
    this.terminalActivity.noteCreated(created, opts)
    return created
  }

  startWindowTabTerminal(
    // The launch lifecycle runs as main's agent launches do, against the whole service.
    this: OrcaRuntimeService,
    ...args: WindowTabStartArgs
  ): Promise<RuntimeTerminalCreate> {
    return this.windowTabStarts.start(this, ...args)
  }

  createAgentSession(
    request: RuntimeCreateAgentSessionRequest,
    caller?: RuntimeAgentSessionRpcCaller
  ): Promise<RuntimeCreateAgentSessionResult> {
    return this.agentSessionCreation.create(request, caller)
  }

  ensureAgentSession(
    request: RuntimeEnsureAgentSessionRequest,
    caller?: RuntimeAgentSessionRpcCaller
  ): Promise<RuntimeEnsureAgentSessionResult> {
    return this.agentSessionResumption.ensure(request, caller)
  }

  dedupeTerminalCreate(
    ...args: Parameters<RemoteTerminalCreates['dedupe']>
  ): Promise<RuntimeTerminalCreate> {
    return this.remoteTerminalCreates.dedupe(...args)
  }

  resolveAgentTerminalCreateOptions(
    ...args: Parameters<RuntimeAgentLaunchPreparation['resolveCreateOptions']>
  ): Promise<TerminalCreateOptions> {
    return this.agentLaunchPreparation.resolveCreateOptions(...args)
  }

  checkFreshTerminalStart(
    ...args: Parameters<RuntimeAgentLaunchPreparation['checkFreshStart']>
  ): Promise<void> {
    return this.agentLaunchPreparation.checkFreshStart(...args)
  }

  getPtyExecutionHostMetadata(
    ptyId: string | null
  ): ReturnType<SpawnedTerminals['executionHostMetadata']> {
    return this.spawnedTerminals.executionHostMetadata(ptyId)
  }

  launchAgentTerminal(
    ...args: Parameters<AgentTerminalLaunches['launch']>
  ): Promise<RuntimeTerminalCreate> {
    return this.agentTerminalLaunches.launch(...args)
  }

  // Cellular handoff and CLI timeouts can lose worktree.create responses; join/reuse successes by clientMutationId and drop failures for fresh retries.
  dedupeWorktreeCreate<T>(options: WorktreeCreateDedupeOptions, run: () => Promise<T>): Promise<T> {
    return this.worktreeCreateIdempotency.run(options, run)
  }

  movePaneLaunchFacts(from: string, to: string, ptyId: string | null): void {
    this.paneStarts.moveLaunchFacts(from, to, ptyId)
  }

  protected layoutCommandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    return this.layoutCommandRuns.runFor(command)
  }

  protected notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void {
    this.paneStarter().noteEndedOnItsOwn(pty.ptyId)
    this.terminalActivity.noteEnded(pty)
  }

  /** What a view's attach finds once any start of the pane settled. */
  async settledPaneForAttach(pane: { worktreeId: string; tabId: string; leafId: string }): Promise<{
    ptyId: string | null | undefined
    consumed: boolean
    /** It keeps a sleep or resume record: with no live terminal, it wakes on view. */
    resumable: boolean
    start: PaneStartFact | null
  }> {
    const found = await this.settledPaneStart(pane)
    const paneKey = `${pane.tabId}:${pane.leafId}`
    const session = this.getWorkspaceSessionForWorktree(pane.worktreeId)
    return {
      ...found,
      resumable: storedPaneResumeRecordIn(session, pane),
      start: this.paneStarts.startStatuses.peekBoundTo(paneKey, found.ptyId ?? undefined)
    }
  }

  /** Whether an attached view's terminal still runs (it may exit while registering). */
  isAttachedTerminalLive(ptyId: string): boolean {
    return this.ptysById.get(ptyId)?.connected === true
  }

  protected onPtyConnectedLive(ptyId: string): void {
    this.paneStarts.clearSleepingBoundTo(ptyId, this.store)
  }
}
