import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { restartIdleAgyChats } from '../../rpc/methods/accounts/antigravity-chat-backend'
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
import { usageLimitAccountSources } from './usage-limit-account-usage'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import {
  automaticAccountSwitchAfter,
  automaticAccountSwitchHistoryWrites
} from '../../../../shared/settings/host-owned-settings'
import { normalizeProviderAccountOrder } from '../../../../shared/agent-accounts/provider-account-order'
import type { RecoveryContextCache } from '../lifecycle/structured-session-recovery-options'
import { hostSleepKey } from '../../terminal/stop/worktree-terminal-sleep-key'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { resolveHostStructuredAgentLaunchEnvironment } from '../launch/structured-agent-launch-support'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { sameAccountHome } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-route'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'

/** agy's saved accounts and sign-in methods share one home, so a hold reads which one starts now. */
function withSavedAccounts(
  sources: ReturnType<typeof usageLimitAccountSources>,
  readAntigravityChatAuth: () => unknown
) {
  const { witness, ...accounts } = agyUsageLimitAccounts(readAntigravityChatAuth, {
    onDirectLoginChanged: () => restartIdleAgyChats({ runtime: 'host' })
  })
  return {
    ...sources,
    ...accounts,
    accountWitness: (provider: string) => sources.accountWitness(provider) + witness(provider)
  }
}

export abstract class RuntimeStructuredAgentHost extends OrcaRuntimeWithStartTuiIdleVisibleReadProbe {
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
      // Resolve plain folder workspaces as well as git worktrees.
      resolveWorkspacePath: async (workspaceId) =>
        (await this.resolveRuntimeFileTarget(`id:${workspaceId}`)).worktree.path,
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
    let agyHost = false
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
    return {
      isEnabled: () => settings().nativeChatAutoContinueAfterUsageLimit === true,
      isAccountSwitchingEnabled: () => settings().experimentalAccountSwitching === true,
      subscribe: (changed) => this.requireStore().onSettingsChanged?.(changed) ?? (() => {}),
      subscribeSwitchEvidence: (changed) => {
        const stopUsage = this.accounts.usageRateLimits()?.onSwitchUsageChanged(changed)
        const stopSettings = this.requireStore().onSettingsChanged?.((updates) => {
          if (
            'experimentalAccountSwitching' in updates ||
            'automaticAccountSwitching' in updates ||
            'providerAccountOrder' in updates
          ) {
            changed('claude')
            changed('codex')
            changed('antigravity')
          }
          if (
            'claudeManagedAccounts' in updates ||
            'activeClaudeManagedAccountIdsByRuntime' in updates ||
            'claudeOAuthUsageEnabled' in updates
          ) {
            changed('claude')
          }
          if (
            'codexManagedAccounts' in updates ||
            'activeCodexManagedAccountIdsByRuntime' in updates
          ) {
            changed('codex')
          }
          if ('antigravityChatAuth' in updates) {
            changed('antigravity')
          }
        })
        return () => {
          stopUsage?.()
          stopSettings?.()
        }
      },
      isWorkspaceAsleep: (workspaceId, hostId) =>
        hostId === undefined
          ? this.isWorktreeTerminalSleepHeld(workspaceId)
          : this.terminalSleepStateByHostWorktree.has(hostSleepKey(hostId, workspaceId)),
      automaticSwitchAfter: (provider) =>
        provider === 'antigravity' && !agyHost
          ? Infinity
          : automaticAccountSwitchAfter(settings(), provider),
      refreshSwitchUsage: async (provider, trigger, isCurrent) => {
        const value = settings()
        const rateLimits = this.accounts.usageRateLimits()
        if (!rateLimits || !isCurrent()) {
          return
        }
        if (provider === 'antigravity') {
          if (agyHost && savedChatAuthIsPersonal(value.antigravityChatAuth)) {
            await rateLimits.refreshSwitchUsage(provider, [], isCurrent)
          }
          return
        }
        const selection = this.accounts.hostAccountSelection(provider)
        if (!selection?.accountMutationIdle()) {
          return
        }
        const id = (
          provider === 'claude' ? normalizeClaudeRuntimeSelection : normalizeCodexRuntimeSelection
        )(value).host
        const roster =
          provider === 'claude' ? value.claudeManagedAccounts : value.codexManagedAccounts
        const ids = normalizeProviderAccountOrder<{ id: string }>(
          roster.filter(({ id: accountId }) => accountId !== id),
          value.providerAccountOrder?.[provider]
        ).map((account) => account.id)
        if (!ids.length) {
          return
        }
        const home = await this.resolveStructuredAgentLaunchAccountHome(trigger.record, 'identity')
        const scope =
          home && sameAccountHome(home, trigger.home)
            ? await sources.accountUsage(provider, home)
            : undefined
        if (scope?.account || scope?.bootstrap) {
          await rateLimits.refreshSwitchUsage(
            provider,
            ids,
            () => isCurrent() && settings() === value && selection.accountMutationIdle()
          )
        }
      },
      switchAccountAfterLimit: async (input) => {
        if (settings().experimentalAccountSwitching !== true) {
          return
        }
        const { provider } = input
        const rateLimits = this.accounts.usageRateLimits()
        const store = this.requireStore()
        const saveHistory = (
          automaticAccountSwitchHistory: AccountSwitchSettings['automaticAccountSwitchHistory']
        ) => {
          const patch = { automaticAccountSwitchHistory }
          automaticAccountSwitchHistoryWrites.add(patch)
          store.updateSettings?.(patch)
        }
        if (provider === 'antigravity') {
          if (!agyHost || !rateLimits || !store.flushPendingOrThrowAsync || !store.updateSettings) {
            return
          }
          const { switchAntigravityAfterLimit } =
            await import('../../../providers/accounts/automatic-antigravity-account-switch')
          return switchAntigravityAfterLimit(input, {
            runtime: {
              requireStore: () => store,
              getUsageRateLimits: () => rateLimits,
              onAntigravityAccountSwitched: (change) => this.onAntigravityAccountSwitched(change)
            },
            rateLimits,
            settings,
            saveHistory: (antigravity) =>
              saveHistory({ ...settings().automaticAccountSwitchHistory, antigravity }),
            flushHistory: () =>
              store.flushPendingOrThrowAsync!({
                drainToStableGeneration: false,
                trackedOnly: true
              }),
            launchEnvironment: (value) =>
              resolveHostStructuredAgentLaunchEnvironment('antigravity', value, true),
            now: Date.now
          })
        }
        const selection = this.accounts.hostAccountSelection(provider)
        if (!rateLimits || !selection?.accountMutationIdle()) {
          return
        }
        const [{ switchAccountAfterLimit }, { structuredSessionRecoveryOptions }] =
          await Promise.all([
            import('../../../providers/accounts/automatic-account-switch'),
            import('../lifecycle/structured-session-recovery-options')
          ])
        const legacy = { ...input, provider }
        return switchAccountAfterLimit(legacy, {
          settings,
          saveHistory,
          rateLimits,
          now: Date.now,
          launchEnv: () => ({
            ...process.env,
            ...this.structuredAgentLaunchEnv(provider, settings())
          }),
          launchHome: (record) => this.resolveStructuredAgentLaunchAccountHome(record, 'identity'),
          accountUsage: (home) => sources.accountUsage(provider, home),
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
        })
      },
      readAccountRecovery: async (input) => {
        if (
          this.requireStore().getSettings().experimentalAccountSwitching !== true ||
          (input.record.provider !== 'claude' && input.record.provider !== 'codex')
        ) {
          return undefined
        }
        const { resolveNextAccount } =
          await import('../../../providers/accounts/next-account-resolution')
        return resolveNextAccount(input, {
          settings,
          rateLimits: this.accounts.usageRateLimits(),
          now: Date.now()
        })
      },
      ...withSavedAccounts(sources, () => settings().antigravityChatAuth)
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
    ...args: Parameters<
      OrcaRuntimeWithPruneMobileSessionTabGroupLayout['refreshStructuredConversationTabTitle']
    >
  ): ReturnType<
    OrcaRuntimeWithPruneMobileSessionTabGroupLayout['refreshStructuredConversationTabTitle']
  >

  abstract resolveStructuredAgentAccountHome(
    ...args: Parameters<
      OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['resolveStructuredAgentAccountHome']
    >
  ): ReturnType<
    OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['resolveStructuredAgentAccountHome']
  >

  abstract resolveStructuredAgentLaunchAccountHome(
    ...args: Parameters<
      OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['resolveStructuredAgentLaunchAccountHome']
    >
  ): ReturnType<
    OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['resolveStructuredAgentLaunchAccountHome']
  >

  abstract prepareStructuredAgentLaunchAccountHome(
    ...args: Parameters<
      OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['prepareStructuredAgentLaunchAccountHome']
    >
  ): ReturnType<
    OrcaRuntimeWithGetStructuredAgentSessionCreateSupport['prepareStructuredAgentLaunchAccountHome']
  >

  abstract codexSystemDefaultHomeSelected(): boolean

  protected abstract assertStructuredChatAcquireAdmissible(
    record: AgentSessionRecord
  ): Promise<void>
}
