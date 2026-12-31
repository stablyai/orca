import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { finiteTimestamp } from '#shared/settings/host-owned-settings'
import { readAccountSoftUsageCap, SOFT_USAGE_CAP_PROVIDERS } from '#shared/settings/soft-usage-caps'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { getAntigravityAccountService } from '../../antigravity/accounts/native-account-host'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../runtime/agent-session/launch/structured-agent-launch-support'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isWslGuestProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { latestAccountReading } from './next-account-resolution'
import { manualSoftCapOverrides } from './manual-soft-cap-override'
import { createProactiveAntigravitySoftCapSwitcher } from './proactive-antigravity-soft-cap-switch'
import {
  createProactiveSoftCapSwitcher,
  type ProactiveSoftCapProvider
} from './proactive-soft-cap-switch'
import { automaticHostPick, hostSelectionId } from './host-account-mutation-queue'

export async function resolveProviderHostHome(
  provider: OrderedAccountProvider,
  store: Pick<Store, 'getSettings'>,
  claudeRuntimeAuth: {
    router: Pick<
      ClaudeRuntimeAuthService['router'],
      'userHome' | 'accountHome' | 'systemDefaultHome' | 'systemDefaultLoginAsync'
    >
  },
  codexRuntimeHome: Pick<
    CodexRuntimeHomeService,
    'resolveSelectedHostAccountCodexHomePathForResumeAsync'
  >
): Promise<AgentSessionAccountHome | null> {
  const settings = store.getSettings()
  if (provider === 'claude') {
    const activeId = hostSelectionId('claude', settings)
    const { router } = claudeRuntimeAuth
    const account = activeId
      ? settings.claudeManagedAccounts.find((entry) => entry.id === activeId)
      : undefined
    if (!account) {
      return { variable: 'CLAUDE_CONFIG_DIR', path: router.systemDefaultHome() }
    }
    // Use the selected profile's effective launch home rather than personal ~/.claude so billing checks match launch.
    const profileHome = router.accountHome(account.id)
    const profileLogin = await readClaudeFolderLoginAsync(
      await claudeStateFileAsync(profileHome, router.userHome)
    )
    if (profileLogin) {
      return { variable: 'CLAUDE_CONFIG_DIR', path: profileHome }
    }
    const systemLogin = await router.systemDefaultLoginAsync()
    const covered = Boolean(systemLogin && isSameClaudeLogin(account, systemLogin))
    return {
      variable: 'CLAUDE_CONFIG_DIR',
      path: covered ? router.systemDefaultHome() : profileHome
    }
  }
  const activeId = hostSelectionId('codex', settings)
  const account = activeId
    ? settings.codexManagedAccounts.find((entry) => entry.id === activeId)
    : undefined
  const path =
    account?.managedHomePath ??
    (await codexRuntimeHome.resolveSelectedHostAccountCodexHomePathForResumeAsync())
  return path ? { variable: 'CODEX_HOME', path } : null
}

function readSavedManualFloor(
  settings: ReturnType<Store['getSettings']>,
  provider: ProactiveSoftCapProvider
): number {
  return Math.max(
    finiteTimestamp(settings.automaticAccountSwitchHistory?.[provider]?.through),
    finiteTimestamp(settings.automaticAccountSwitchFloors?.[provider])
  )
}

function createManualSoftCapFloorObserver(store: Store, rateLimits: RateLimitService) {
  const initialSettings = store.getSettings()
  const lastObservedFloors: Record<ProactiveSoftCapProvider, number> = {
    claude: readSavedManualFloor(initialSettings, 'claude'),
    codex: readSavedManualFloor(initialSettings, 'codex'),
    antigravity: readSavedManualFloor(initialSettings, 'antigravity')
  }
  const captureProvider = (provider: ProactiveSoftCapProvider): void => {
    const settings = store.getSettings()
    const floor = readSavedManualFloor(settings, provider)
    if (floor <= lastObservedFloors[provider]) {
      return
    }
    lastObservedFloors[provider] = floor
    if (!isAutomaticSwitchingOn(settings, provider)) {
      return
    }
    const accountId =
      provider === 'antigravity'
        ? AGY_HOST_SELECTION.current()
        : hostSelectionId(provider, settings)
    if (
      !accountId ||
      (provider !== 'antigravity' && automaticHostPick(provider, settings) === accountId)
    ) {
      return
    }
    const reading =
      provider === 'antigravity'
        ? (rateLimits.cachedAntigravityAccounts().find((entry) => entry.accountId === accountId)
            ?.rateLimits ?? null)
        : latestAccountReading(rateLimits.cachedAccountUsage(provider, true), accountId)
    manualSoftCapOverrides.noteManualPick({
      provider,
      accountId,
      floor,
      cap: readAccountSoftUsageCap(settings, provider, accountId),
      reading,
      now: Date.now()
    })
  }
  return {
    captureFloors: () => {
      for (const provider of SOFT_USAGE_CAP_PROVIDERS) {
        captureProvider(provider)
      }
    },
    reconcileCaps: () => {
      const settings = store.getSettings()
      for (const provider of SOFT_USAGE_CAP_PROVIDERS) {
        manualSoftCapOverrides.reconcileConfiguredCaps(provider, settings)
      }
    }
  }
}

/** Wires Codex idle-chat release parity and proactive soft-cap switching on usage/settings changes. */
export function installProviderAccountSoftCapHooks(deps: {
  store: Store
  rateLimits: RateLimitService
  codexAccounts: CodexAccountService
  codexRuntimeHome: CodexRuntimeHomeService
  claudeAccounts: ClaudeAccountService
  claudeRuntimeAuth: ClaudeRuntimeAuthService
}): { checkProactiveSoftCapSwitch: (provider: ProactiveSoftCapProvider) => Promise<void> } {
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
  const antigravitySelectionRuntime = {
    requireStore: () => store,
    getUsageRateLimits: () => rateLimits,
    onAntigravityAccountSwitched: async () => ({})
  }
  const agyHostReady =
    process.platform !== 'linux'
      ? Promise.resolve(true)
      : process.env.WSL_DISTRO_NAME?.trim() || process.env.WSL_INTEROP?.trim()
        ? Promise.resolve(false)
        : isWslGuestProcessAsync().then((isWsl) => !isWsl)
  const antigravitySwitcher = createProactiveAntigravitySoftCapSwitcher({
    settings: () => store.getSettings(),
    rateLimits: () => rateLimits,
    getService: () => getAntigravityAccountService({ runtime: 'host' }),
    isAgyHostReady: () => agyHostReady,
    launchEnv: (settings) =>
      resolveHostStructuredAgentLaunchEnvironment('antigravity', settings, true),
    hasActiveStreamingTurn: () =>
      getStructuredAgentSessionHost()?.reads.hasActiveTurnForAgent('antigravity') === true,
    select: async (service, accountId, guard) => {
      const agyService = await getAntigravityAccountService({ runtime: 'host' })
      if (agyService !== service) {
        return undefined
      }
      return applyAntigravityAccountSelection(
        antigravitySelectionRuntime,
        agyService,
        {
          target: { runtime: 'host', wslDistro: null },
          accountId,
          movesRunningSessions: true
        },
        guard
      )
    }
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
        : codexAccounts.selectHostAccountIfIdle(id, beforeCommit),
    checkAntigravity: () => antigravitySwitcher.check()
  })
  manualSoftCapOverrides.attachPersistence({
    read: () => store.getSettings().manualSoftCapOverrides,
    write: (next) => {
      store.updateSettings({ manualSoftCapOverrides: next }, { notifyListeners: false })
    }
  })
  const manualFloorObserver = createManualSoftCapFloorObserver(store, rateLimits)
  rateLimits.onUsageRevision(() => {
    void switcher.checkAll()
  })
  store.onSettingsChanged((updates) => {
    if ('softUsageCaps' in updates) {
      manualFloorObserver.reconcileCaps()
    }
    if ('automaticAccountSwitchFloors' in updates) {
      manualFloorObserver.captureFloors()
    }
    if (
      'softUsageCaps' in updates ||
      'automaticAccountSwitching' in updates ||
      'automaticAccountSwitchingByProvider' in updates ||
      'pausedAccounts' in updates ||
      'antigravityChatAuth' in updates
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
