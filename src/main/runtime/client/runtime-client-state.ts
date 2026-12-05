import type { RuntimeBrowserClientPage } from '../browser/client-pages/runtime-browser-client-page'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { toWireWorkspaceId } from '../session-tabs/person/person-workspace-target'
import { OrcaRuntimeWithStateFields } from '../construction/runtime-construction'
import {
  persistClientHostedBrowserPages,
  rehydrateClientHostedBrowserPages
} from '../browser/client-pages/client-hosted-browser-page-persistence'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

import {
  type ExecutionHostId,
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { killAllProcessesForWorktree } from '../workspaces/removal/lazy-worktree-teardown'
import type { MemorySnapshot, StatsSummary } from '../../../shared/diagnostics/process-stats-types'
import { collectMemorySnapshot } from '../../memory/collector'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type {
  AgentListPublication,
  AgentListVerdictUpdate,
  AgentPaneActivityChange
} from '../../../shared/agent-status/presentation/agent-list-status'
import { AgentListVerdictMirror, type AgentListChangeListener } from './agent-list-verdict-mirror'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { RuntimeClientSettingsUpdate } from './settings/runtime-client-settings-shape'
import type { AgentLaunchSettingsMutation } from '../../../shared/agent-launch/choices/agent-launch-settings'
import type { TerminalQuickCommand } from '../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { TerminalQuickCommandMutation } from '../../../shared/terminal/quick-commands/terminal-quick-commands'
import type { NativeChatSessionOptionSettingsMutation } from '../../../shared/native-chat/input/native-chat-session-options'
import type { WorktreeTerminalStopOptions } from '../terminal/stop/worktree-terminal-stop-options'
import type { PtyLivenessVerdict } from '../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { TerminalAgent } from '../../../shared/agent-status/identity/terminal-agent'
import { GENERIC_PROCESS_NAME_AGENTS } from '../../../shared/agent-status/process/agent-process-recognition'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import {
  RuntimePerforceCommands,
  installRuntimePerforceCommandSurface,
  type RuntimePerforceCommandSurface
} from '../runtime-perforce-commands'
import { RuntimePerforceCopyCommands } from '../runtime-perforce-copy-commands'

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: The constructor installs the Perforce command surface.
export abstract class OrcaRuntimeWithPtyForegroundProcessReads extends OrcaRuntimeWithStateFields {
  // Why here: this layer owns the PTY stop and reaches the later-layer purge the copy commands need.
  protected abstract purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): void

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithStateFields>) {
    super(...args)
    installRuntimePerforceCommandSurface(this, {
      workspaces: new RuntimePerforceCommands({
        resolveRuntimeFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
        getRuntimeSettings: () => this.store?.getSettings?.() ?? {},
        getCommitMessageAgentEnvironment: () => this.accounts.getCommitMessageAgentEnvironment()
      }),
      copies: new RuntimePerforceCopyCommands({
        resolveRepo: (selector) => this.resolveRepoSelector(selector),
        getStore: () => this.requireStore(),
        getRuntimeSettings: () => this.store?.getSettings?.() ?? {},
        acquireFileWatcherRemoval: (...args) => this.acquireFileWatcherRemoval(...args),
        stopWorkspaceTerminals: (...args) => this.stopPtysForDestructiveWorktreeRemoval(...args),
        forgetWorktree: (...args) => this.purgeRemovedWorktree(this.requireStore(), ...args),
        worktreesChanged: (repoId) => {
          this.invalidateWorktreeScanCacheForRepo(repoId)
          this.notifyWorktreesChanged(repoId)
        },
        reposChanged: () => this.notifyReposChanged()
      })
    })
  }

  abstract retireStructuredAgentSessionTabFromSnapshot(sessionId: string): boolean

  abstract getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null

  abstract forgetStructuredSessionMail(sessionId: string): void

  abstract stopTerminalsForWorktree(
    worktreeSelector: string,
    options: WorktreeTerminalStopOptions
  ): Promise<{ stopped: number }>

  protected abstract setWorkspaceSessionForWorktree(
    worktreeId: string,
    session: WorkspaceSessionState
  ): void

  protected abstract getWorkspaceSessionForWorktree(
    worktreeId: string
  ): WorkspaceSessionState | null

  get ptyForegroundProcessReads() {
    return this.ptyForegroundAgent.getReads()
  }

  refreshPtyForegroundAgentFromController(
    ptyId: string,
    options: { afterTitleObservation?: number } = {}
  ): Promise<boolean> {
    return this.ptyForegroundAgent.refresh(ptyId, options.afterTitleObservation ?? 0)
  }

  /** Live unambiguous foreground agent for `handle` right now; null when unavailable or a shared basename. */
  async identifyLiveTerminalAgent(handle: string): Promise<TerminalAgent | null> {
    let ptyId: string | null = null
    try {
      ptyId = this.getTerminalPtyIdForHandle(handle)
    } catch {
      return null
    }
    if (!ptyId) {
      return null
    }
    const agent = await this.ptyForegroundAgent.identifyForeground(ptyId)
    return agent && !GENERIC_PROCESS_NAME_AGENTS.has(agent) ? agent : null
  }

  // Compatibility seam for diagnostics/tests that inspect waiter ownership.
  get messageWaitersByHandle() {
    return this.messageWaiters.map
  }

  /** Rehydrate before attach; fleet restarts can kill client guests too, leaving only persisted page records.
   * Startup owns ordering and I/O so runtime construction stays free of persistence reads. */
  rehydrateClientHostedBrowserPages(): void {
    if (!this.store?.getWorkspaceSession) {
      return
    }
    try {
      const registry = getRuntimeBrowserPageRegistry(this)
      const liveRepoIds = new Set((this.store.getRepos?.() ?? []).map((repo) => repo.id))
      rehydrateClientHostedBrowserPages(registry, {
        listWorkspaceSessions: () => this.listWorkspaceSessionPartitions(),
        // Match hydration's repo discriminant: stale sessions for removed repos must not resurrect tabs.
        isKnownWorktree: (worktreeId) => {
          const ownerRepoId = splitWorktreeIdForFilesystem(worktreeId)?.repoId
          return !ownerRepoId || liveRepoIds.has(ownerRepoId)
        }
      })
      for (const page of registry.everyPage()) {
        this.persistedClientHostedBrowserWorktreeIds.add(page.workspaceId)
      }
    } catch (error) {
      console.warn('[browser-host-lease] client page rehydration failed:', error)
    }
  }

  /** Skip session reads for workspaces without client pages on this hot terminal/editor-change seam.
   *  A Home saves its teammates' own workspaces' pages too, each in their partition. */
  protected persistClientHostedBrowserPagesForWorktree(worktreeId: string): void {
    const registry = getRuntimeBrowserPageRegistry(this)
    const lists = new Set([worktreeId])
    for (const id of [
      ...this.persistedClientHostedBrowserWorktreeIds,
      ...registry.everyPage().map((page) => page.workspaceId)
    ]) {
      if (toWireWorkspaceId(id) === worktreeId) {
        lists.add(id)
      }
    }
    for (const list of lists) {
      this.persistClientHostedBrowserPagesOfList(list, registry.pagesOf(list))
    }
  }

  private persistClientHostedBrowserPagesOfList(
    list: string,
    pages: readonly RuntimeBrowserClientPage[]
  ): void {
    const hasPages = pages.length > 0
    if (!hasPages && !this.persistedClientHostedBrowserWorktreeIds.has(list)) {
      return
    }
    if (hasPages) {
      this.persistedClientHostedBrowserWorktreeIds.add(list)
    } else {
      this.persistedClientHostedBrowserWorktreeIds.delete(list)
    }
    persistClientHostedBrowserPages(
      {
        getWorkspaceSession: (id) => this.getWorkspaceSessionForWorktree(id),
        setWorkspaceSession: (id, session) => this.setWorkspaceSessionForWorktree(id, session)
      },
      pages,
      list
    )
  }

  protected listWorkspaceSessionPartitions(): WorkspaceSessionState[] {
    const hostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    for (const repo of this.store?.getRepos?.() ?? []) {
      hostIds.add(getRepoExecutionHostId(repo))
    }
    // The teammates' partition saves their own workspaces' pages.
    return [...hostIds, TEAMMATE_HOMES_SESSION_PARTITION].flatMap((hostId) => {
      const session = this.store?.getWorkspaceSession?.(hostId)
      return session ? [session] : []
    })
  }

  getLocalProvider(): IPtyProvider | null {
    return this.getLocalProviderFn ? this.getLocalProviderFn() : null
  }

  protected async stopPtysForDestructiveWorktreeRemoval(
    worktreeId: string,
    options: { connectionId?: string; allowUnverifiedStop?: boolean } = {}
  ): Promise<void> {
    const { connectionId, allowUnverifiedStop } = options
    // This process has no SSH PTY provider and cannot stop that host's terminals.
    const provider = connectionId ? null : this.getLocalProvider()
    if (!provider) {
      throw new Error(`PTY provider unavailable for worktree deletion: ${worktreeId}`)
    }
    const teardownResult = await killAllProcessesForWorktree(worktreeId, {
      runtime: this,
      // Host-fence path-derived ids so same-id workspaces on other connections survive.
      resolvedWorktreeId: worktreeId,
      localProvider: provider,
      onPtyStopped: this.onPtyStopped ?? undefined,
      requirePhysicalStop: true,
      // #11960: only explicit Force Delete bypasses unverified-stop refusal.
      ...(allowUnverifiedStop ? { allowUnverifiedStop: true } : {})
    })
    // Include structured chats in removal totals even when no PTY was stopped.
    const structuredStopped = teardownResult.structuredStopped ?? 0
    const total =
      teardownResult.runtimeStopped +
      teardownResult.providerStopped +
      teardownResult.registryStopped +
      structuredStopped
    if (total > 0) {
      console.info(
        `[worktree-teardown] ${worktreeId} killed runtime=${teardownResult.runtimeStopped} provider=${teardownResult.providerStopped} registry=${teardownResult.registryStopped} structured=${structuredStopped}`
      )
    }
  }

  getStatsSummary(): StatsSummary | null {
    return this.stats?.getSummary() ?? null
  }

  getMemorySnapshot(): Promise<MemorySnapshot> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return collectMemorySnapshot(this.store)
  }

  getUIState(): PersistedUIState {
    if (!this.store?.getUI) {
      throw new Error('runtime_unavailable')
    }
    return this.store.getUI()
  }

  getWorkspaceSessionForHost(hostId: ExecutionHostId): WorkspaceSessionState | null {
    return this.store?.getWorkspaceSession?.(hostId) ?? null
  }

  updateUIState(updates: Partial<PersistedUIState>): PersistedUIState {
    if (!this.store?.getUI || !this.store.updateUI) {
      throw new Error('runtime_unavailable')
    }
    this.store.updateUI(updates)
    return this.store.getUI()
  }

  /** The live desktop window's Agents-list verdicts; null with no window, so worktree.ps claims none. */
  private readonly agentList = new AgentListVerdictMirror(() =>
    this.emitClientEvent({ type: 'agentListChanged' })
  )

  readAgentListPublication(): AgentListPublication | null {
    return this.agentList.read()
  }

  setAgentListPublication(next: AgentListPublication | null): void {
    this.agentList.set(next)
  }

  applyAgentListUpdate(update: AgentListVerdictUpdate | null): void {
    this.agentList.apply(update)
  }

  /** Hides the list while the window reloads; a cancelled reload restores it. */
  withholdAgentList(): void {
    this.agentList.withhold()
  }

  restoreAgentList(): void {
    this.agentList.restore()
  }

  /** In-process readers that re-project only the panes whose verdicts changed. */
  onAgentListChanged(listener: AgentListChangeListener): () => void {
    return this.agentList.subscribe(listener)
  }

  /** Applies through the window's own Activity actions and keeps the verdicts it answers with, so the next worktree.ps already shows them. */
  async applyAgentPaneActivity(change: AgentPaneActivityChange): Promise<void> {
    if (!this.notifier?.applyAgentPaneActivity) {
      throw new Error('agent_activity_needs_desktop_window')
    }
    this.setAgentListPublication(await this.notifier.applyAgentPaneActivity(change))
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedUIState {
    if (!this.store?.recordFeatureInteraction) {
      throw new Error('runtime_unavailable')
    }
    return this.store.recordFeatureInteraction(id)
  }

  getClientSettings() {
    return this.clientSettings.get()
  }

  async updateClientSettings(updates: RuntimeClientSettingsUpdate) {
    return await this.clientSettings.update(updates)
  }

  getClientTerminalQuickCommands(): TerminalQuickCommand[] {
    return this.clientSettings.getTerminalQuickCommands()
  }

  /** The "New projects open on" host, which desktop's Linear and Jira pages read from. */
  getClientDefaultScopeHost(): ExecutionHostId {
    return getSettingsFocusedExecutionHostId(this.store?.getSettings?.())
  }

  getClientAgentLaunchSettings() {
    return this.clientSettings.getAgentLaunch()
  }

  mutateClientAgentLaunchSettings(mutation: AgentLaunchSettingsMutation) {
    return this.clientSettings.mutateAgentLaunch(mutation)
  }

  updateClientTerminalQuickCommands(
    mutation: TerminalQuickCommandMutation
  ): TerminalQuickCommand[] {
    return this.clientSettings.updateTerminalQuickCommands(mutation)
  }

  updateClientPRBotAuthorOverride(args: { author: string; isBot: boolean }) {
    return this.clientSettings.updatePRBotAuthorOverride(args)
  }

  updateClientNativeChatSessionOptions(mutation: NativeChatSessionOptionSettingsMutation): void {
    this.clientSettings.updateNativeChatSessionOptions(mutation)
  }

  listAutomations(): Automation[] {
    return this.automation.list()
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions -- SAFETY: This merge models the constructor-installed Perforce methods.
export interface OrcaRuntimeWithPtyForegroundProcessReads extends RuntimePerforceCommandSurface {}
