import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import type { TeammateHomeBots } from '../records/agent-session-record-home-names'
import type { AgentSessionRecordStoreLocation } from '../records/agent-session-record-store-slot'
import {
  localAgentSessionRecordStoreLocation,
  startLocalAgentSessionRecordStoreOpen,
  type AgentSessionRecordStoreStartupOpen
} from '../records/local-agent-session-record-store-startup-open'
import { ensureStructuredAgentModelCatalogOwner } from '../model-catalog/structured-agent-model-catalog-wiring'
import type { StructuredAgentModelCatalogDeps } from './structured-agent-runtime-registration-types'
import { resolveStructuredCodexAccountKind } from '../environment/structured-agent-account-home'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { claudeStructuredAuthPolicyForSettings } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  structuredAgentLaunchEnv,
  type StructuredAgentLaunchEnvSettings
} from '../environment/structured-agent-launch-env'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeWorkspaceCatalog } from '../../workspaces/catalog/workspace-catalog'
import type { OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController } from '../../terminal/lifecycle/pty-worktree-refresh'
import type { RuntimeAccountController } from '../environment/runtime-account-controller'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport } from '../../session-tabs/chat/structured-session-create-support'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { OrcaRuntimeWithStartTuiIdleVisibleReadProbe } from '../../terminal/wait/terminal-wait-visible-probe'
import {
  hostShellEnvironment,
  hostShellEnvironmentRevision
} from '../environment/structured-agent-shell-environment'
import { createHostAccountRecovery } from './account-recovery-turn-feed'
import {
  usageLimitAccountSources,
  usageLimitAutoContinueSwitchDeps,
  withSavedAccounts
} from './usage-limit-account-usage'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import { continuesAfterUsageLimit } from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { createSupersededRunCheck } from '../../../native-chat/agent-session-wire/recovery/superseded-scheduled-automation-sessions'
import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import {
  isCodexPaneAccountsWarm,
  peekCodexPaneAccount,
  warmCodexPaneAccounts
} from '../../../codex/configuration/homes/codex-pane-account-registry'
import { createHostAutomaticSwitchAdapters } from './automatic-switch-host-adapters'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'

type TabGroupLayout = OrcaRuntimeWithPruneMobileSessionTabGroupLayout
type CreateSupport = OrcaRuntimeWithGetStructuredAgentSessionCreateSupport

export abstract class RuntimeStructuredAgentHost extends OrcaRuntimeWithStartTuiIdleVisibleReadProbe {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe' | 'phaseOf'>
  private cachedAutomaticSwitch?: ReturnType<
    RuntimeStructuredAgentHost['buildAutomaticSwitchRuntime']
  >
  /** The bots every record-store open of this runtime titles teammates' Homes by. */
  protected readonly teammateHomeBots: TeammateHomeBots = () => this.store?.getBots?.() ?? []

  /** The local record store as every opener of this runtime opens it. */
  protected recordStoreLocation(): AgentSessionRecordStoreLocation {
    return localAgentSessionRecordStoreLocation(
      this.legacyStructuredSessionTabIds,
      this.teammateHomeBots
    )
  }

  /** Starts the saved-chat open early; the next startup restoration consumes this attempt. */
  beginStructuredAgentSessionStartupOpen(
    maintenanceAfter: Promise<void>,
    open?: AgentSessionRecordStoreStartupOpen
  ): void {
    this.structuredAgentSessionStartupOpen =
      open ?? startLocalAgentSessionRecordStoreOpen(this.recordStoreLocation(), maintenanceAfter)
  }

  /** Apply the host-owning desktop's account overlay to configured agent environment. */
  protected structuredAgentLaunchEnv(
    agent: StructuredAgentId,
    settings: Partial<StructuredAgentLaunchEnvSettings>
  ) {
    return structuredAgentLaunchEnv(agent, settings, this.accounts.hostLaunchEnvFor(agent))
  }

  protected structuredAgentCatalogDependencies(): StructuredAgentModelCatalogDeps &
    Pick<StructuredAgentSessionRuntimeDeps, 'bindClaudeRateLimits'> &
    Pick<StructuredAgentSessionRuntimeDeps, 'createWorkspacePathResolver'> {
    const getSettings = () => this.requireStore().getSettings()
    return {
      stateDirectory: getProfileUserDataPath(),
      // Resolve plain folder workspaces as well as git worktrees (using TaskFolder root for multi-repo workspaces).
      // A moved project's chat keeps its folder once its row is gone or its drive letter is reused.
      resolveWorkspacePath: async (workspaceId) =>
        wslMovedChatFolder(this.store, workspaceId) ??
        this.resolveRuntimeWorkspacePath(workspaceId),
      createWorkspacePathResolver: () => this.createRuntimeWorkspacePathResolver(),
      resolveClaudeCommand: (options) =>
        resolveStructuredAgentCommandAsync('claude', getSettings(), options),
      resolveCodexCommand: (options) =>
        resolveStructuredAgentCommandAsync('codex', getSettings(), options),
      resolveLaunchArgs: (agent) => structuredAgentConfiguredArgs(agent, getSettings()),
      resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(getSettings()),
      resolveClaudeAuthPolicy: () => claudeStructuredAuthPolicyForSettings(getSettings()),
      resolveAgentLaunchEnv: (agent) =>
        isTuiAgent(agent) ? this.structuredAgentLaunchEnv(agent, getSettings()) : {},
      resolveAgentCommandSettings: () => getSettings(),
      resolveCodexAccountKind: (home) => resolveStructuredCodexAccountKind(home, getSettings()),
      bindClaudeRateLimits: (home, accountId) =>
        this.accounts.usageRateLimits()?.bindClaudeRateLimits(home, accountId),
      resolveAgentAccountHome: (agent) => this.resolveStructuredAgentAccountHome(agent, 'catalog'),
      ...(this.prepareCodexCatalogProbeHomeFn
        ? { prepareCodexCatalogProbeHome: this.prepareCodexCatalogProbeHomeFn }
        : {})
    }
  }

  async structuredAgentModelCatalog() {
    return (await ensureStructuredAgentModelCatalogOwner(this.structuredAgentCatalogDependencies()))
      .modelCatalog
  }

  getAutomaticSwitchRuntime() {
    return (this.cachedAutomaticSwitch ??= this.buildAutomaticSwitchRuntime())
  }

  protected override retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void {
    this.cachedAutomaticSwitch?.paneMover.notePtyExited(ptyId)
    super.retirePtyAgentLaunchAuthority(ptyId, confirmedExit)
  }

  private buildAutomaticSwitchRuntime() {
    const settings = (): AccountSwitchSettings => this.requireStore().getSettings()
    let agyHost =
      process.platform !== 'linux' ||
      !(process.env.WSL_DISTRO_NAME?.trim() || process.env.WSL_INTEROP?.trim())
    const agyHostReady =
      process.platform === 'linux' && agyHost
        ? isWslGuestProcessAsync().then((wsl) => (agyHost = !wsl))
        : Promise.resolve(agyHost)
    const sources = usageLimitAccountSources({
      rateLimits: () => this.accounts.usageRateLimits(),
      settings,
      shellEnvironment: () => hostShellEnvironment(true),
      shellEnvironmentRevision: hostShellEnvironmentRevision,
      claudeLaunchEnv: (value) => this.structuredAgentLaunchEnv('claude', value)
    })
    const accountSources = withSavedAccounts(sources, () => settings().antigravityChatAuth)
    const recovery = createHostAccountRecovery(
      settings,
      (provider) => this.structuredAgentLaunchEnv(provider, settings()),
      this.accounts
    )
    const stateKey = (provider: AutomaticAccountSwitchProvider, now: number, extra = '') =>
      `${accountSources.accountWitness(provider)}:${recovery.activeCooldownKeys(provider, now).join(',')}${extra}`
    const paneMover = new AutomaticPaneMover({
      paneRestartDispatchId: (key) => this.paneRestartDispatchId(key),
      capturePaneRestartWorker: (pane) => this.capturePaneRestartWorker(pane),
      isSwitchingEnabled: () => settings().automaticAccountSwitching === true,
      continuesAfterUsageLimit: () => continuesAfterUsageLimit(settings()),
      phaseOf: (paneKey) => this.agentTransitions.phaseOf(paneKey),
      restartRefusalBeforeStop: (pty) => this.restartRefusalBeforeStop(pty),
      restartAgentPaneInPlace: (...args) => this.restartAgentPaneInPlace(...args)
    })
    this.requireStore().onSettingsChanged?.((updates) => {
      if (
        'activeClaudeManagedAccountId' in updates ||
        'activeClaudeManagedAccountIdsByRuntime' in updates
      ) {
        this.claudeSelectionEpoch += 1
      }
      if ('automaticAccountSwitching' in updates && updates.automaticAccountSwitching !== true) {
        paneMover.clearHolderSnapshots()
      }
    })
    const adapters = createHostAutomaticSwitchAdapters({
      settings,
      isAgyHost: () => agyHost,
      isAgyHostReady: () => agyHostReady,
      stateKey,
      launchAccountId: accountSources.launchAccountId,
      hostAccountSelection: (provider) => this.accounts.hostAccountSelection(provider),
      usageRateLimits: () => this.accounts.usageRateLimits(),
      hasRecoveredAfter: recovery.hasRecoveredAfter,
      structuredAgentLaunchEnv: (provider, value) => this.structuredAgentLaunchEnv(provider, value),
      launchHome: (record) => this.resolveStructuredAgentLaunchAccountHome(record, 'identity'),
      hostLaunchHome: (provider) => this.resolveStructuredAgentAccountHome(provider, 'read'),
      // A moved project's chat has no row, or one whose drive letter was reused.
      resolveWorkspacePath: async (id) =>
        wslMovedChatFolder(this.store, id) ??
        (await this.resolveRuntimeFileTarget(`id:${id}`)).worktree.path,
      requireStore: () => this.requireStore(),
      onAntigravityAccountSwitched: (change) => this.onAntigravityAccountSwitched(change),
      terminalRuntime: {
        ptysById: this.ptysById,
        ptyController: () => this.ptyController,
        restartedClaudePanes: this.restartedClaudePanes,
        getClaudeSelectionEpoch: () => this.claudeSelectionEpoch,
        agyTerminalNotes: this.agyTerminalNotes,
        agyPanePlans: () => this.agyPanePlans,
        handleByPtyId: this.handleByPtyId,
        claudeAgentTeams: this.claudeAgentTeams,
        accounts: this.accounts,
        store: () => this.store ?? undefined,
        isReattachedPty: (pty) => this.reattachedProviderSequenceByPtyId.has(pty.ptyId),
        getPtyRecordForPaneKey: (paneKey) => this.getPtyRecordForPaneKey(paneKey) ?? undefined,
        paneOfPty: (pty) => this.paneOfPty(pty),
        listClaudePanes: () => this.listClaudePanes(),
        snapshotAgyHostPtys: () => this.snapshotAgyHostPtys(),
        claudePaneOf: (pty) => this.claudePaneOf(pty),
        codexPaneAccount: (ptyId) => peekCodexPaneAccount(ptyId),
        codexLaunchHome: () => {
          try {
            const codex = this.accounts.hostAccountSelection('codex')
            return codex && 'runtimeHomeService' in codex
              ? codex.runtimeHomeService.resolveHostCodexHomePathForLaunchReadOnly()
              : undefined
          } catch {
            return undefined
          }
        },
        readLiveTerminalScreenLines: (ptyId) =>
          this.readHeadlessVisibleTerminalState(ptyId).then(
            (state) => state?.lines ?? null,
            () => null
          ),
        isCodexPaneAccountsWarm,
        warmCodexPaneAccounts,
        sleepingAgentSessionForPane: (worktreeId, paneKey) =>
          this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[
            paneKey
          ],
        getAgentStatusRowsForPane: (paneKey) => this.getAgentStatusRowsForPane(paneKey),
        getAgentStatusRowsForSessionId: (sessionId) =>
          agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId),
        agyTerminalOf: (pty) => this.agyTerminalOf(pty),
        agyInFront: (ptyId) => this.agyInFront(ptyId),
        forgetAgyInvocation: (ptyId) => this.forgetAgyInvocation(ptyId)
      }
    })
    return {
      adapters,
      paneMover,
      accountSources,
      recovery,
      readCooldowns: (p: AutomaticSwitchProvider, now: number) => recovery.readCooldowns(p, now)
    }
  }

  /** Read the setting live so turning it off stops every pending automatic continuation. */
  protected usageLimitAutoContinueHostDeps(): StructuredAgentSessionHostDeps['usageLimitAutoContinue'] {
    const rt = this.getAutomaticSwitchRuntime()
    return {
      ...usageLimitAutoContinueSwitchDeps(
        () => this.requireStore().getSettings(),
        () => this.accounts.usageRateLimits(),
        (patch) => this.requireStore().updateSettings?.(patch),
        rt.recovery.options
      ),
      isAccountSwitchingEnabled: () => true,
      subscribe: (changed) => this.requireStore().onSettingsChanged?.(changed) ?? (() => {}),
      isWorkspaceAsleep: this.isWorktreeTerminalSleepHeld.bind(this),
      isSupersededRun: createSupersededRunCheck(() => this.store?.getAutomationRunsSnapshot?.()),
      automaticSwitchAdapters: rt.adapters,
      ...rt.accountSources
    }
  }

  protected abstract listResolvedWorktreeSnapshot(
    ...args: Parameters<RuntimeWorkspaceCatalog['listResolvedWorktreeSnapshot']>
  ): ReturnType<RuntimeWorkspaceCatalog['listResolvedWorktreeSnapshot']>

  protected abstract refreshPtyWorktreeRecordsFromController(
    ...args: Parameters<
      OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController['refreshPtyWorktreeRecordsFromController']
    >
  ): ReturnType<
    OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController['refreshPtyWorktreeRecordsFromController']
  >

  protected abstract isWorktreeTerminalSleepHeld(
    workspaceId: string,
    host?: ExecutionHostId,
    awake?: boolean
  ): boolean

  abstract notifyFolderWorkspaceChanged(): void

  abstract notifyBranchRenamed(repoId: string): void

  abstract notifyWorktreeFolderRenamed(
    repoId: string,
    oldWorktreeId: string,
    newWorktreeId: string
  ): void

  declare getCommitMessageAgentEnvironmentResolvers: RuntimeAccountController['getCommitMessageAgentEnvironment']
  abstract refreshStructuredConversationTabTitle(
    ...args: Parameters<TabGroupLayout['refreshStructuredConversationTabTitle']>
  ): ReturnType<TabGroupLayout['refreshStructuredConversationTabTitle']>
  abstract resolveStructuredAgentAccountHome(
    ...args: Parameters<CreateSupport['resolveStructuredAgentAccountHome']>
  ): ReturnType<CreateSupport['resolveStructuredAgentAccountHome']>
  abstract resolveStructuredAgentLaunchAccountHome(
    ...args: Parameters<CreateSupport['resolveStructuredAgentLaunchAccountHome']>
  ): ReturnType<CreateSupport['resolveStructuredAgentLaunchAccountHome']>
  abstract prepareStructuredAgentLaunchAccountHome(
    ...args: Parameters<CreateSupport['prepareStructuredAgentLaunchAccountHome']>
  ): ReturnType<CreateSupport['prepareStructuredAgentLaunchAccountHome']>
  abstract prepareSelectedCodexHomeForChat(
    ...args: Parameters<CreateSupport['prepareSelectedCodexHomeForChat']>
  ): ReturnType<CreateSupport['prepareSelectedCodexHomeForChat']>
  abstract codexSystemDefaultHomeSelected(): boolean
  protected abstract assertStructuredChatAcquireAdmissible(
    record: AgentSessionRecord
  ): Promise<void>
}
