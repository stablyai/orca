import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { createAntigravityUsageLimitAutoSwitcher } from '../../../antigravity/antigravity-auto-switch'
import { antigravitySignInHoldsNativeLogin } from '../../../antigravity/antigravity-chat-sign-in'
import {
  getAntigravityAccountService,
  getAntigravityAccountVaultPath
} from '../../../antigravity/native-account-host'
import { withBriefKeychainAccess } from '../../../antigravity/native-macos-credentials'
import { credentialFileExists } from '../../../credentials/credential-file-io'
import { selectAntigravityAccount } from '../../rpc/methods/accounts/antigravity-account-select'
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

  protected structuredAgentCatalogDependencies(): StructuredAgentModelCatalogDeps {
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
    const readSettings = () => this.requireStore().getSettings()
    const autoSwitcher = createAntigravityUsageLimitAutoSwitcher({
      isEnabled: () => readSettings().antigravityAutoSwitchAccountOnUsageLimit === true,
      signInRunning: antigravitySignInHoldsNativeLogin,
      currentTarget: AGY_HOST_SELECTION.target,
      readVault: async () => {
        if (!(await credentialFileExists(getAntigravityAccountVaultPath()))) {
          return null
        }
        const accountService = await getAntigravityAccountService({ runtime: 'host' })
        return (await accountService.runPromptFreeUsageOp(({ store }) => store.read())) ?? null
      },
      selectAccount: (accountId) =>
        withBriefKeychainAccess(async () => {
          await selectAntigravityAccount(
            { target: { runtime: 'host' }, accountId, runningSessions: 'keep' },
            {
              requireStore: () => this.requireStore(),
              getUsageRateLimits: () => this.accounts.usageRateLimits(),
              onAntigravityAccountSwitched: (change) => this.onAntigravityAccountSwitched(change)
            },
            { includeChatBackend: false }
          )
        }),
      logger: {
        warn: (message, meta) => console.warn(`[antigravity] ${message}:`, meta)
      }
    })
    const saved = withSavedAccounts(
      usageLimitAccountSources({
        rateLimits: () => this.accounts.usageRateLimits(),
        settings: readSettings,
        // The last capture: this runs every sweep pass and must not start a login shell.
        shellEnvironment: () => hostShellEnvironment(true),
        shellEnvironmentRevision: hostShellEnvironmentRevision,
        claudeLaunchEnv: (settings) => this.structuredAgentLaunchEnv('claude', settings)
      }),
      () => readSettings().antigravityChatAuth
    )
    return {
      isEnabled: () => readSettings().nativeChatAutoContinueAfterUsageLimit === true,
      subscribe: (changed) => this.requireStore().onSettingsChanged?.(changed) ?? (() => {}),
      isWorkspaceAsleep: (workspaceId) => this.isWorktreeTerminalSleepHeld(workspaceId),
      ...saved,
      subscribeAccounts: (changed) => {
        const stopSaved = saved.subscribeAccounts(changed)
        let autoSwitchEnabled = readSettings().antigravityAutoSwitchAccountOnUsageLimit === true
        const stopAutoSwitchSetting =
          this.requireStore().onSettingsChanged?.(() => {
            const next = readSettings().antigravityAutoSwitchAccountOnUsageLimit === true
            if (next !== autoSwitchEnabled) {
              autoSwitchEnabled = next
              if (next) {
                changed()
              } else {
                autoSwitcher.resetKeychainBlock()
              }
            }
          }) ?? (() => {})
        return () => {
          stopSaved()
          stopAutoSwitchSetting()
        }
      },
      autoSwitchAccount: async ({ provider, limitedAccountId, knownLimitedAccountIds, now }) =>
        provider === 'antigravity'
          ? autoSwitcher.maybeSwitch({ limitedAccountId, knownLimitedAccountIds, now })
          : false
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

  protected abstract assertStructuredChatAcquireAdmissible(
    record: AgentSessionRecord
  ): Promise<void>
}
