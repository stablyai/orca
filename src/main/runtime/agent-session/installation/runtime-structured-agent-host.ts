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
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { liveProviderAccountHomes } from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-switch'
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
import { antigravityChatSignIn } from '../../../antigravity/antigravity-chat-account'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'
import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { RecoveryContextCache } from '../lifecycle/structured-session-recovery-options'
import { hostSleepKey } from '../../terminal/stop/worktree-terminal-sleep-key'
import type {
  AccountSwitchSettings,
  AccountSwitchStatePatch
} from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { resolveHostStructuredAgentLaunchEnvironment } from '../launch/structured-agent-launch-support'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'

type TabGroupLayout = OrcaRuntimeWithPruneMobileSessionTabGroupLayout
type CreateSupport = OrcaRuntimeWithGetStructuredAgentSessionCreateSupport
type PtyRefresh = OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController

export abstract class RuntimeStructuredAgentHost extends OrcaRuntimeWithStartTuiIdleVisibleReadProbe {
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

  /** Read the setting live so turning it off stops every pending automatic continuation. */
  protected usageLimitAutoContinueHostDeps(): StructuredAgentSessionHostDeps['usageLimitAutoContinue'] {
    const settings = (): AccountSwitchSettings => this.requireStore().getSettings()
    let agyHost = process.platform !== 'linux'
    if (process.platform === 'linux') {
      void isWslGuestProcessAsync().then((wsl) => {
        agyHost = !wsl
      })
    }
    const transcripts = new WeakMap<AgentSessionRecord, RecoveryContextCache>()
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
    const managedAdapter = (
      provider: OrderedAccountProvider,
      label: string
    ): AutomaticSwitchAdapter => ({
      provider,
      label,
      after: () => automaticAccountSwitchAfter(settings(), provider),
      idle: () => this.accounts.hostAccountSelection(provider)?.accountMutationIdle() ?? true,
      stateKey: (now) => stateKey(provider, now),
      switch: async (input) => {
        const selection = this.accounts.hostAccountSelection(provider)
        if (!selection?.accountMutationIdle()) {
          return
        }
        const store = this.requireStore()
        const [
          { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit },
          { structuredSessionRecoveryOptions }
        ] = await Promise.all([
          import('../../../providers/accounts/automatic-account-switch'),
          import('../lifecycle/structured-session-recovery-options')
        ])
        return switchAccountAfterLimit(
          { ...input, provider },
          {
            lane: MANAGED_ACCOUNT_LANES[provider],
            settings,
            saveState: (patch: AccountSwitchStatePatch) => {
              store.updateSettings?.(patch)
            },
            rateLimits: this.accounts.usageRateLimits(),
            liveAccountHomes: () =>
              liveProviderAccountHomes(getStructuredAgentSessionHost(), provider),
            markSignedOut: (id, signedOutAt) => selection.markAccountSignedOut(id, signedOutAt),
            now: Date.now,
            launchEnv: () => ({
              ...process.env,
              ...this.structuredAgentLaunchEnv(provider, settings())
            }),
            launchHome: (record) =>
              this.resolveStructuredAgentLaunchAccountHome(record, 'identity'),
            transcript: async (record, env, assertCurrent) => {
              const cache = transcripts.get(record) ?? {}
              transcripts.set(record, cache)
              const recovery = await structuredSessionRecoveryOptions(record, env, {
                cache,
                resolveWorkspacePath: async (id) =>
                  (await this.resolveRuntimeFileTarget(`id:${id}`)).worktree.path,
                assertCurrent
              })
              return recovery.transcriptPath
            },
            canPrepare: selection.accountMutationIdle,
            select: (id, beforeCommit) => selection.selectHostAccountIfIdle(id, beforeCommit)
          }
        )
      }
    })
    const antigravityAdapter: AutomaticSwitchAdapter = {
      provider: 'antigravity',
      label: 'Antigravity',
      after: () => (agyHost ? automaticAccountSwitchAfter(settings(), 'antigravity') : Infinity),
      idle: () => true,
      stateKey: (now) => stateKey('antigravity', now, `:${antigravityChatSignIn.get().revision}`),
      holdsAcquire: true,
      switch: async (input) => {
        const store = this.requireStore()
        if (!agyHost || !store.flushPendingOrThrowAsync || !store.updateSettings) {
          return
        }
        const rateLimits = this.accounts.usageRateLimits()
        const { switchAntigravityAfterLimit } =
          await import('../../../providers/accounts/automatic-antigravity-account-switch')
        return switchAntigravityAfterLimit(input, {
          runtime: {
            requireStore: () => store,
            getUsageRateLimits: () => rateLimits,
            onAntigravityAccountSwitched: (change) => this.onAntigravityAccountSwitched(change)
          },
          settings,
          saveState: (patch: AccountSwitchStatePatch) => {
            store.updateSettings?.(patch)
          },
          flushState: () =>
            store.flushPendingOrThrowAsync!({
              drainToStableGeneration: false,
              trackedOnly: true
            }),
          launchEnvironment: (value) =>
            resolveHostStructuredAgentLaunchEnvironment('antigravity', value, true),
          now: Date.now
        })
      }
    }
    const automaticSwitchAdapters: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter> =
      new Map(
        [
          managedAdapter('claude', 'Claude'),
          managedAdapter('codex', 'Codex'),
          antigravityAdapter
        ].map((adapter) => [adapter.provider, adapter])
      )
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
      automaticSwitchAdapters,
      ...accountSources
    }
  }

  protected abstract listResolvedWorktreeSnapshot(
    ...args: Parameters<RuntimeWorkspaceCatalog['listResolvedWorktreeSnapshot']>
  ): ReturnType<RuntimeWorkspaceCatalog['listResolvedWorktreeSnapshot']>

  protected abstract refreshPtyWorktreeRecordsFromController(
    ...args: Parameters<PtyRefresh['refreshPtyWorktreeRecordsFromController']>
  ): ReturnType<PtyRefresh['refreshPtyWorktreeRecordsFromController']>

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
  abstract verifyStructuredAgentLaunchAccess(
    ...args: Parameters<CreateSupport['verifyStructuredAgentLaunchAccess']>
  ): ReturnType<CreateSupport['verifyStructuredAgentLaunchAccess']>
  abstract assertStructuredAgentAccess(record: AgentSessionRecord): Promise<void> | undefined
  abstract prepareStructuredAgentLaunchAccountHome(
    ...args: Parameters<CreateSupport['prepareStructuredAgentLaunchAccountHome']>
  ): ReturnType<CreateSupport['prepareStructuredAgentLaunchAccountHome']>
  abstract codexSystemDefaultHomeSelected(): boolean
  protected abstract assertStructuredChatAcquireAdmissible(
    record: AgentSessionRecord
  ): Promise<void>
}
