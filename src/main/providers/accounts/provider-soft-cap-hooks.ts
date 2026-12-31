import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createProactiveSoftCapSwitcher } from './proactive-soft-cap-switch'
import { hostSelectionId } from './host-account-mutation-queue'

async function resolveProviderHostHome(
  provider: OrderedAccountProvider,
  store: Store,
  claudeRuntimeAuth: ClaudeRuntimeAuthService,
  codexRuntimeHome: CodexRuntimeHomeService
): Promise<AgentSessionAccountHome | null> {
  if (provider === 'claude') {
    const dir = claudeRuntimeAuth.getRuntimeConfigDir({ runtime: 'host' })
    return dir ? { variable: 'CLAUDE_CONFIG_DIR', path: dir } : null
  }
  const settings = store.getSettings()
  const activeId = hostSelectionId('codex', settings)
  const account = activeId
    ? settings.codexManagedAccounts.find((entry) => entry.id === activeId)
    : undefined
  const path =
    account?.managedHomePath ??
    (await codexRuntimeHome.resolveSelectedHostAccountCodexHomePathForResumeAsync())
  return path ? { variable: 'CODEX_HOME', path } : null
}

/** Wires Codex idle-chat release parity and proactive soft-cap switching on usage/settings changes. */
export function installProviderAccountSoftCapHooks(deps: {
  store: Store
  rateLimits: RateLimitService
  codexAccounts: CodexAccountService
  codexRuntimeHome: CodexRuntimeHomeService
  claudeAccounts: ClaudeAccountService
  claudeRuntimeAuth: ClaudeRuntimeAuthService
}): { checkProactiveSoftCapSwitch: (provider: OrderedAccountProvider) => Promise<void> } {
  const { store, rateLimits, codexAccounts, codexRuntimeHome, claudeAccounts, claudeRuntimeAuth } =
    deps
  // Parity with Claude/Antigravity: idle Codex chats restart on the newly selected account.
  codexAccounts.onSelectionApplied((committed) => {
    void import('../../native-chat/agent-session-wire/host/structured-agent-session-account-switch')
      .then(({ releaseIdleChatsOnOtherAccount }) =>
        releaseIdleChatsOnOtherAccount(getStructuredAgentSessionHost(), 'codex', committed)
      )
      .catch((error: unknown) => {
        console.warn('[accounts] Failed to release idle chats after Codex account switch:', error)
      })
  })
  const switcher = createProactiveSoftCapSwitcher({
    settings: () => store.getSettings(),
    saveState: (patch) => {
      store.updateSettings(patch)
    },
    rateLimits: () => rateLimits,
    launchEnv: (provider) => ({
      ...process.env,
      ...store.getSettings().agentDefaultEnv?.[provider]
    }),
    hostLaunchHome: async (provider) =>
      resolveProviderHostHome(provider, store, claudeRuntimeAuth, codexRuntimeHome),
    canPrepare: (provider) =>
      provider === 'claude'
        ? claudeAccounts.accountMutationIdle()
        : codexAccounts.accountMutationIdle(),
    hasActiveStreamingTurn: (provider) =>
      getStructuredAgentSessionHost()?.reads.hasActiveTurnForAgent(provider) === true,
    select: (provider, id, beforeCommit) =>
      provider === 'claude'
        ? claudeAccounts.selectHostAccountIfIdle(id, beforeCommit)
        : codexAccounts.selectHostAccountIfIdle(id, beforeCommit)
  })
  rateLimits.onUsageRevision(() => {
    void switcher.checkAll()
  })
  store.onSettingsChanged((updates) => {
    if (
      'softUsageCaps' in updates ||
      'automaticAccountSwitching' in updates ||
      'automaticAccountSwitchingByProvider' in updates ||
      'pausedAccounts' in updates
    ) {
      void switcher.checkAll()
    }
  })
  return {
    checkProactiveSoftCapSwitch: async (provider) => {
      await switcher.check(provider)
    }
  }
}
