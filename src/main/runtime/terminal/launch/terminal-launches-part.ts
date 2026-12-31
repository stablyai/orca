import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRuntime } from '#shared/agent-launch/startup/agent-launch-runtime'
import type {
  SleepingAgentSessionRecord,
  TerminalLaunchResult
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isRestoreSpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import { captureDesktopBrowserBridgeRequesterPin } from '../../desktop-browser-bridge/desktop-browser-bridge-requester'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeAgentSessionCreation } from '../../session-construction/agent-session/runtime-agent-session-creation'
import type { RuntimeAgentSessionResumption } from '../../session-construction/agent-session/runtime-agent-session-resumption'
import { PaneRestartCommands } from '../../session-lifecycle/projection/pane-restart-commands'
import { HookSilentSendGuard } from '../input/terminal-hook-silent-send-guard'
import { RegisteredLaunches } from '../lifecycle/registered-launches'
import type { PaneLaunchConfigOf } from '../stop/hook-status-resume-records'
import { createAgentLaunchControls, type AgentLaunchControls } from './agent-launch-controls'
import {
  newWorktreeLaunchScope,
  resolveAgentLaunchRuntime,
  resolveStartupAgentLaunchRuntime
} from './agent-launch-scope-runtime'
import type { AgentTerminalLaunches } from './agent-terminal-launches'
import type { FailedStartPanes } from './failed-start-panes'
import { launchStatement, reportedLaunchStatement } from './launch-evidence'
import type { MainPaneSplits } from './main-pane-splits'
import { listMobileTerminalShellChoices } from './mobile-terminal-shell-refusal'
import {
  RuntimeMobileTerminalCommands,
  type MobileTerminalCommand,
  type MobileTerminalCommandOptions,
  type MobileTerminalResumeCommand
} from './mobile-terminal-startup'
import type { RemoteTerminalCreates } from './remote-terminal-creates'
import type { RuntimeAgentLaunchPreparation } from './runtime-agent-launch-preparation'
import { SavedTerminalLaunchResults } from './saved-terminal-launch-results'
import type { SpawnedTerminals } from './spawned-terminals'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { TerminalLaunches, TerminalLaunchesDeps } from './terminal-launches-contract'
import type { TerminalSplits } from './terminal-splits'
import { createTerminalStartControls, type TerminalStartControls } from './terminal-start-controls'
import type { WindowTabStartArgs } from './window-tab-starts'

export class TerminalLaunchesPart implements TerminalLaunches {
  readonly paneRestartCommands: PaneRestartCommands
  readonly registeredLaunches: RegisteredLaunches
  readonly mobileTerminalCommands: RuntimeMobileTerminalCommands
  readonly hookSilentSendGuard: HookSilentSendGuard

  // Workspaces whose Setup tab opened before the agent tab that belongs ahead of it.
  private readonly workspacesAwaitingAgentTab = new Set<string>()
  private readonly savedLaunchResults: SavedTerminalLaunchResults
  private readonly agentLaunches: AgentLaunchControls
  private readonly terminalStarts: TerminalStartControls

  constructor(private readonly deps: TerminalLaunchesDeps) {
    const { host, records, catalog, ptyHost, agents, startupPrompts } = deps
    this.paneRestartCommands = new PaneRestartCommands({
      getStore: () => host.store,
      // The PTY's own workspace: finding it by pane walks every saved tab.
      getSavedRecord: (pty) => this.savedRecordIn(pty.worktreeId, records.paneOfPty(pty).paneKey),
      getStatusRows: (pty) => {
        const { paneKey } = records.paneOfPty(pty)
        return paneKey ? agents.getAgentStatusRowsForPane(paneKey) : []
      },
      resolveLaunchScope: (...scope) => catalog.resolveTerminalWorkspaceLaunchScope(...scope),
      resolveResumeCommand: (...resume) => this.resolveMobileSessionResumeCommand(...resume),
      resolveFreshCommand: (workspace, agent, recordedLaunch) =>
        this.resolveMobileSessionTerminalCommand(workspace, { agent, recordedLaunch }),
      resolveLaunchRuntime: (workspace, agent) => this.resolveAgentLaunchRuntime(workspace, agent)
    })
    this.registeredLaunches = new RegisteredLaunches(
      records.terminalIdentity,
      {
        paneOf: (pty) => records.paneOfPty(pty),
        watchLaunchComposer: (ptyId, agent) => startupPrompts.watchLaunchComposer(ptyId, agent)
      },
      ptyHost.daemonLaunchNotes
    )
    this.hookSilentSendGuard = new HookSilentSendGuard({
      getPtyId: (handle) => agents.getTerminalAgentStatusPtyId(handle),
      getForegroundProcess: async (ptyId) => (await agents.ptyForegroundAgent.read(ptyId))?.process,
      getPaneKey: (handle) => records.getPaneKeyForTerminalHandle(handle),
      getHandlesForPty: (ptyId) => records.getExistingTerminalHandlesForPtyId(ptyId),
      getHookRows: (paneKey, handle) =>
        host.inputs.getPublicAgentStatusSnapshotForPane?.(paneKey, handle) ?? [],
      getPaneAgent: (ptyId) => agents.getPaneTerminalAgent(ptyId),
      getTitle: (handle, ptyId) => agents.getTerminalAgentStatusSnapshot(handle, ptyId).title
    })
    this.savedLaunchResults = new SavedTerminalLaunchResults({
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getPtyForPane: (paneKey) => records.getPtyRecordForPaneKey(paneKey)
    })
    this.mobileTerminalCommands = new RuntimeMobileTerminalCommands({
      getStore: () => host.store,
      resolveAgentLaunchRuntime: (workspace, agent) =>
        this.resolveAgentLaunchRuntime(workspace, agent)
    })
    const createTerminal: FailedStartPanes['create'] = (...args) => this.createTerminal(...args)
    this.agentLaunches = createAgentLaunchControls(deps, {
      createTerminal,
      resolveAgentLaunchRuntime: (workspace, agent) =>
        this.resolveAgentLaunchRuntime(workspace, agent)
    })
    this.terminalStarts = createTerminalStartControls(deps, {
      createTerminal,
      agentLaunches: this.agentLaunches,
      savedLaunchResults: this.savedLaunchResults,
      workspacesAwaitingAgentTab: this.workspacesAwaitingAgentTab
    })
  }

  async createTerminal(
    ...args: Parameters<FailedStartPanes['create']>
  ): Promise<RuntimeTerminalCreate> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this.deps.host.service)
    const created = await this.terminalStarts.failedStartPanes.create(...args)
    const opts = args[1]
    if (
      !created.isReattach &&
      opts?.resumeOrigin !== 'saved' &&
      !isRestoreSpawnIntent(opts?.spawnIntent)
    ) {
      pinBridge({ kind: 'terminal', id: created.handle })
    }
    this.deps.agents.terminalActivity.noteCreated(created, opts)
    return created
  }

  private equalizeSplits(requested: boolean | undefined): boolean {
    return requested ?? this.deps.host.store?.getSettings().terminalEqualizeSplits !== false
  }

  async splitTerminal(
    ...[handle, options, createdWorktree]: Parameters<TerminalSplits['split']>
  ): Promise<RuntimeTerminalSplit> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this.deps.host.service)
    const equalize = this.equalizeSplits(options?.equalize)
    const split = await this.terminalStarts.terminalSplits.split(
      handle,
      { ...options, equalize },
      createdWorktree
    )
    // A CLI split can arrive as a layout frame without a split request in the window.
    const settings =
      options?.notifyEqualizedSplit && equalize ? this.deps.host.store?.getSettings() : undefined
    // Chat UI never spends the notice, so without the mode check every split would message the window.
    if (
      settings?.terminalEqualizeSplitsNoticePending &&
      settings.agentDefaultSurface === 'terminal'
    ) {
      const worktreeId = this.deps.records.handles.get(split.handle)?.worktreeId
      if (worktreeId) {
        this.deps.window.notifier?.terminalSplitEqualized(worktreeId, split.tabId)
      }
    }
    this.deps.agents.terminalActivity.noteSplit(split)
    pinBridge({ kind: 'terminal', id: split.handle }, handle)
    return split
  }

  /** `terminal.split` from a view that names its pane. */
  async splitTerminalPane(
    ...[source, options]: Parameters<MainPaneSplits['splitNamed']>
  ): Promise<RuntimeTerminalSplit> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this.deps.host.service)
    const split = await this.terminalStarts.mainPaneSplits.splitNamed(source, {
      ...options,
      equalize: this.equalizeSplits(options.equalize)
    })
    this.deps.agents.terminalActivity.noteSplit(split)
    pinBridge({ kind: 'terminal', id: split.handle })
    return split
  }

  startWindowTabTerminal(...args: WindowTabStartArgs): Promise<RuntimeTerminalCreate> {
    return this.terminalStarts.windowTabStarts.start(this.deps.host.service, ...args)
  }

  launchAgentTerminal(
    ...args: Parameters<AgentTerminalLaunches['launch']>
  ): Promise<RuntimeTerminalCreate> {
    return this.agentLaunches.agentTerminalLaunches.launch(...args)
  }

  createAgentSession(
    ...args: Parameters<RuntimeAgentSessionCreation['create']>
  ): ReturnType<RuntimeAgentSessionCreation['create']> {
    return this.agentLaunches.agentSessionCreation.create(...args)
  }

  ensureAgentSession(
    ...args: Parameters<RuntimeAgentSessionResumption['ensure']>
  ): ReturnType<RuntimeAgentSessionResumption['ensure']> {
    return this.agentLaunches.agentSessionResumption.ensure(...args)
  }

  dedupeTerminalCreate(
    ...args: Parameters<RemoteTerminalCreates['dedupe']>
  ): Promise<RuntimeTerminalCreate> {
    return this.agentLaunches.remoteTerminalCreates.dedupe(...args)
  }

  resolveAgentTerminalCreateOptions(
    ...args: Parameters<RuntimeAgentLaunchPreparation['resolveCreateOptions']>
  ): Promise<TerminalCreateOptions> {
    return this.agentLaunches.preparation.resolveCreateOptions(...args)
  }

  /** Plan a pane spawn through the host launch planner, including runtime attribution. */
  async planAgentPaneLaunch(
    worktreeId: string,
    opts: TerminalCreateOptions,
    sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  ): Promise<TerminalCreateOptions> {
    const workspace = await this.deps.catalog.resolveTerminalWorkspaceLaunchScope(
      `id:${worktreeId}`
    )
    return this.resolveAgentTerminalCreateOptions(workspace, opts, sessionOptions)
  }

  checkFreshTerminalStart(
    ...args: Parameters<RuntimeAgentLaunchPreparation['checkFreshStart']>
  ): Promise<void> {
    return this.agentLaunches.preparation.checkFreshStart(...args)
  }

  readonly resolveAgentLaunchRuntime = (
    scope: TerminalWorkspaceLaunchScope,
    agent: TuiAgent | undefined
  ): AgentLaunchRuntime =>
    resolveAgentLaunchRuntime(this.deps.host.requireStore(), scope, undefined, agent)

  resolveStartupAgentLaunchRuntime(
    repo: Repo,
    agent: TuiAgent,
    scope?: TerminalWorkspaceLaunchScope
  ): ReturnType<typeof resolveStartupAgentLaunchRuntime> {
    const store = this.deps.host.requireStore()
    return resolveStartupAgentLaunchRuntime(
      store,
      scope ?? newWorktreeLaunchScope(repo, store.getSettings()),
      agent
    )
  }

  resolveMobileSessionResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: Parameters<RuntimeMobileTerminalCommands['resolveResume']>[1]
  ): MobileTerminalResumeCommand | null {
    return this.mobileTerminalCommands.resolveResume(workspace, record)
  }

  resolveMobileSessionTerminalCommand(
    workspace: TerminalWorkspaceLaunchScope,
    opts: MobileTerminalCommandOptions
  ): Promise<MobileTerminalCommand> {
    return this.mobileTerminalCommands.resolveLaunch(workspace, opts)
  }

  /** The Windows shells a paired client may offer for a new terminal here; empty off Windows and over SSH. */
  async listMobileSessionTerminalShellChoices(
    worktreeSelector: string
  ): ReturnType<typeof listMobileTerminalShellChoices> {
    const { host, catalog } = this.deps
    return listMobileTerminalShellChoices(
      host.store,
      host.store?.getSettings(),
      worktreeSelector,
      (selector) =>
        catalog.resolveTerminalWorkspaceLaunchScope(selector, undefined, { readOnly: true })
    )
  }

  getSetupTerminalTitle(): string {
    return this.deps.host.inputs.getSetupTerminalTitle()
  }

  readonly getLaunchStatementForPaneKey: PaneLaunchConfigOf = (paneKey, report, atRest) =>
    reportedLaunchStatement(
      this.deps.records.getPtyRecordForPaneKey(paneKey),
      report,
      this.savedRecordOf(paneKey),
      atRest
    )

  private savedRecordOf(paneKey: string | null): SleepingAgentSessionRecord | undefined {
    const worktreeId = paneKey && this.deps.records.getTerminalWorktreeIdForPaneKey(paneKey)
    return worktreeId ? this.savedRecordIn(worktreeId, paneKey) : undefined
  }

  private savedRecordIn(
    worktreeId: string,
    paneKey: string | null
  ): SleepingAgentSessionRecord | undefined {
    const session = paneKey && this.deps.sessions.getWorkspaceSessionForWorktree(worktreeId)
    return session ? session.sleepingAgentSessionsByPaneKey?.[paneKey] : undefined
  }

  /** The launch statement for a pane whose PTY the caller already resolved. */
  getLaunchStatementForPty(
    ptyId: string,
    agent: string | null | undefined
  ): ReturnType<typeof launchStatement> {
    return launchStatement(this.deps.records.ptysById.get(ptyId), agent)
  }

  rememberSavedTerminalLaunchResult(ptyId: string, result: TerminalLaunchResult): void {
    this.savedLaunchResults.remember(ptyId, result)
  }

  getTerminalLaunchResult(ptyId: string): TerminalLaunchResult | undefined {
    return this.savedLaunchResults.get(ptyId)
  }

  clearSavedTerminalLaunchOnAgentHook(event: EnrichedAgentHookEventPayload): void {
    this.savedLaunchResults.clearOnAgentHook(event)
  }

  getPtyExecutionHostMetadata(
    ptyId: string | null
  ): ReturnType<SpawnedTerminals['executionHostMetadata']> {
    return this.terminalStarts.spawnedTerminals.executionHostMetadata(ptyId)
  }

  /** Whether an attached view's terminal still runs (it may exit while registering). */
  isAttachedTerminalLive(ptyId: string): boolean {
    return this.deps.records.ptysById.get(ptyId)?.connected === true
  }

  expectAgentTab(worktreeId: string): void {
    this.workspacesAwaitingAgentTab.add(worktreeId)
  }

  awaitsAgentTab(worktreeId: string): boolean {
    return this.workspacesAwaitingAgentTab.has(worktreeId)
  }

  noteAgentTabOpened(worktreeId: string): void {
    this.workspacesAwaitingAgentTab.delete(worktreeId)
  }
}
