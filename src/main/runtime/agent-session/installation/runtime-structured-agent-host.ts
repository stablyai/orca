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
import {
  usageLimitAccountSources,
  usageLimitAutoContinueSwitchDeps,
  withSavedAccounts
} from './usage-limit-account-usage'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import { continuesAfterUsageLimit } from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import { hostSleepKey } from '../../terminal/stop/worktree-terminal-sleep-key'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { collectSupersededScheduledAutomationSessionIds } from '../../../native-chat/agent-session-wire/recovery/superseded-scheduled-automation-sessions'
import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'
import {
  AutomaticPaneMover,
  type AutomaticPaneMoveDeps
} from '../../session-lifecycle/projection/automatic-pane-move'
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
    Pick<StructuredAgentSessionRuntimeDeps, 'bindClaudeRateLimits'> {
    return {
      stateDirectory: getProfileUserDataPath(),
      // Resolve plain folder workspaces as well as git worktrees (using TaskFolder root for multi-repo workspaces).
      resolveWorkspacePath: async (workspaceId) => {
        const resolved = await this.resolveRuntimeFileTarget(`id:${workspaceId}`)
        return resolved.worktree.taskFolderRoot ?? resolved.worktree.path
      },
      resolveClaudeCommand: (options) =>
        resolveStructuredAgentCommandAsync('claude', this.requireStore().getSettings(), options),
      resolveCodexCommand: (options) =>
        resolveStructuredAgentCommandAsync('codex', this.requireStore().getSettings(), options),
      resolveLaunchArgs: (agent) =>
        structuredAgentConfiguredArgs(agent, this.requireStore().getSettings()),
      resolveShellEnvironmentPolicy: () =>
        nativeChatShellEnvironmentPolicy(this.requireStore().getSettings()),
      resolveClaudeAuthPolicy: () =>
        claudeStructuredAuthPolicyForSettings(this.requireStore().getSettings()),
      resolveAgentLaunchEnv: (agent) =>
        isTuiAgent(agent)
          ? this.structuredAgentLaunchEnv(agent, this.requireStore().getSettings())
          : {},
      resolveAgentCommandSettings: () => this.requireStore().getSettings(),
      resolveCodexAccountKind: (home) =>
        resolveStructuredCodexAccountKind(home, this.requireStore().getSettings()),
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

  protected getAutomaticSwitchRuntime() {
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
    const stateKey = (provider: AutomaticAccountSwitchProvider, now: number, extra = '') => {
      const activeCooldowns = Object.entries(settings().accountCooldowns?.[provider] ?? {})
        .filter(([, until]) => Number.isFinite(until) && until > now)
        .map(([key]) => key)
        .sort()
        .join(',')
      return `${accountSources.accountWitness(provider)}:${activeCooldowns}${extra}`
    }
    const paneMove: AutomaticPaneMoveDeps = {
      isSwitchingEnabled: () => settings().automaticAccountSwitching === true,
      continuesAfterUsageLimit: () => continuesAfterUsageLimit(settings()),
      beforeIdleMove: (paneKey) => this.terminalWorkerTurnStops.reportRestingPane(paneKey, true),
      phaseOf: (paneKey) => this.agentTransitions.phaseOf(paneKey),
      restartRefusalBeforeStop: (pty) => this.restartRefusalBeforeStop(pty),
      restartAgentPaneInPlace: (...args) => this.restartAgentPaneInPlace(...args)
    }
    const paneMover = new AutomaticPaneMover(paneMove)
    this.requireStore().onSettingsChanged?.((updates) => {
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
      structuredAgentLaunchEnv: (provider, value) => this.structuredAgentLaunchEnv(provider, value),
      launchHome: (record) => this.resolveStructuredAgentLaunchAccountHome(record, 'identity'),
      hostLaunchHome: (provider) => this.resolveStructuredAgentAccountHome(provider, 'read'),
      resolveWorkspacePath: async (id) =>
        (await this.resolveRuntimeFileTarget(`id:${id}`)).worktree.path,
      requireStore: () => this.requireStore(),
      onAntigravityAccountSwitched: (change) => this.onAntigravityAccountSwitched(change),
      onAutomaticClaudeAccountSelected: () => {
        this.claudeSelectionEpoch += 1
      },
      paneMover,
      paneMove,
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
      readCooldowns: (provider: AutomaticSwitchProvider) => settings().accountCooldowns?.[provider]
    }
  }

  /** Read the setting live so turning it off stops every pending automatic continuation. */
  protected usageLimitAutoContinueHostDeps(): StructuredAgentSessionHostDeps['usageLimitAutoContinue'] {
    const { adapters: automaticSwitchAdapters, accountSources } = this.getAutomaticSwitchRuntime()
    let supersededCache: { expiresAt: number; sessions: Set<string> } | null = null
    return {
      ...usageLimitAutoContinueSwitchDeps(
        () => this.requireStore().getSettings(),
        () => this.accounts.usageRateLimits(),
        (patch) => this.requireStore().updateSettings?.(patch)
      ),
      isAccountSwitchingEnabled: () => true,
      subscribe: (changed) => this.requireStore().onSettingsChanged?.(changed) ?? (() => {}),
      isWorkspaceAsleep: (workspaceId, hostId) =>
        hostId === undefined
          ? this.isWorktreeTerminalSleepHeld(workspaceId)
          : this.terminalSleepStateByHostWorktree.has(hostSleepKey(hostId, workspaceId)),
      isSupersededAutomationSession: (sessionId) => {
        const listRuns = this.requireStore().listAutomationRuns
        if (!listRuns) {
          return false
        }
        const now = Date.now()
        if (!supersededCache || now >= supersededCache.expiresAt) {
          supersededCache = {
            expiresAt: now + 5_000,
            sessions: collectSupersededScheduledAutomationSessionIds(
              listRuns.call(this.requireStore())
            )
          }
        }
        return supersededCache.sessions.has(sessionId)
      },
      automaticSwitchAdapters,
      ...accountSources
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

  protected abstract isWorktreeTerminalSleepHeld(workspaceId: string): boolean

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
  abstract codexSystemDefaultHomeSelected(): boolean
  protected abstract assertStructuredChatAcquireAdmissible(
    record: AgentSessionRecord
  ): Promise<void>
}
