import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'

export type UsageProviderSettings = Pick<
  GlobalSettings,
  'codexManagedAccounts' | 'claudeManagedAccounts' | 'opencodeSessionCookie'
> & {
  // Why: MiniMax/Grok sign-in live on disk, not in settings; main sets these each poll.
  minimaxCookieConfigured: boolean
  minimaxApiKeyConfigured: boolean
  // Main reports safeStorage plan-key presence so ZCode survives reload before the first poll.
  zcodePlanApiKeyConfigured: boolean
  // Main reports OpenCode key presence because the renderer cannot inspect its environment or CLI store.
  opencodeGoApiKeyConfigured: boolean
  grokAuthConfigured: boolean
  cursorAuthConfigured: boolean
  // Opt-in Antigravity usage enabled with agy detected locally.
  antigravityUsageConfigured?: boolean
}

type UsageProviderSnapshots = {
  claude: ProviderRateLimits | null | undefined
  codex: ProviderRateLimits | null | undefined
  opencodeGo: ProviderRateLimits | null | undefined
  kimi: ProviderRateLimits | null | undefined
  kimchi?: ProviderRateLimits | null
  minimax: ProviderRateLimits | null | undefined
  grok: ProviderRateLimits | null | undefined
  antigravity?: ProviderRateLimits | null
  cursor: ProviderRateLimits | null | undefined
  zcode?: ProviderRateLimits | null
  muse?: ProviderRateLimits | null
}

type UsageProviderId = ProviderRateLimits['provider']

// Main owns the on-disk configured flags, so the bar reads them off the polled rate-limit state.
export function withConfiguredUsageFlags(
  base: Partial<UsageProviderSettings> | null | undefined,
  rateLimits: RateLimitState,
  antigravityUsageConfigured: boolean
): Partial<UsageProviderSettings> {
  return {
    ...base,
    antigravityUsageConfigured,
    minimaxCookieConfigured: rateLimits.minimaxCookieConfigured,
    minimaxApiKeyConfigured: rateLimits.minimaxApiKeyConfigured,
    opencodeGoApiKeyConfigured: rateLimits.opencodeGoApiKeyConfigured,
    grokAuthConfigured: rateLimits.grokAuthConfigured,
    cursorAuthConfigured: rateLimits.cursorAuthConfigured,
    zcodePlanApiKeyConfigured: rateLimits.zcodePlanApiKeyConfigured
  }
}

function isProviderSnapshotPending(provider: ProviderRateLimits | null | undefined): boolean {
  return provider == null || (provider.status === 'fetching' && !hasUsageData(provider))
}

// Hide unavailable/unproven snapshots; retain configured providers through transient errors to avoid flicker.
export function isProviderConfigured(
  provider: ProviderRateLimits | null | undefined
): provider is ProviderRateLimits {
  // Older main processes may omit newer provider keys during HMR.
  if (provider == null || provider.status === 'unavailable') {
    return false
  }
  if (provider.status === 'fetching' && !hasUsageData(provider)) {
    return false
  }
  return true
}

export function hasUsageProviderSettings(
  settings: Partial<UsageProviderSettings> | null | undefined
): boolean {
  return Boolean(
    (settings?.codexManagedAccounts?.length ?? 0) > 0 ||
    (settings?.claudeManagedAccounts?.length ?? 0) > 0 ||
    Boolean(settings?.opencodeSessionCookie?.trim()) ||
    settings?.opencodeGoApiKeyConfigured === true ||
    settings?.minimaxCookieConfigured === true ||
    settings?.minimaxApiKeyConfigured === true ||
    settings?.grokAuthConfigured === true ||
    settings?.cursorAuthConfigured === true ||
    settings?.zcodePlanApiKeyConfigured === true ||
    settings?.antigravityUsageConfigured === true
  )
}

export function hasUsageProviderSettingsForProvider(
  providerId: UsageProviderId,
  settings: Partial<UsageProviderSettings> | null | undefined
): boolean {
  if (!settings) {
    return false
  }
  if (providerId === 'claude') {
    return (settings.claudeManagedAccounts?.length ?? 0) > 0
  }
  if (providerId === 'codex') {
    return (settings.codexManagedAccounts?.length ?? 0) > 0
  }
  if (providerId === 'opencode-go') {
    return (
      Boolean(settings.opencodeSessionCookie?.trim()) ||
      settings.opencodeGoApiKeyConfigured === true
    )
  }
  if (providerId === 'minimax') {
    return settings.minimaxCookieConfigured === true || settings.minimaxApiKeyConfigured === true
  }
  if (providerId === 'grok') {
    return settings.grokAuthConfigured === true
  }
  if (providerId === 'cursor') {
    return settings.cursorAuthConfigured === true
  }
  if (providerId === 'zcode') {
    return settings.zcodePlanApiKeyConfigured === true
  }
  if (providerId === 'antigravity') {
    return settings.antigravityUsageConfigured === true
  }
  return false
}

export function createPendingProviderSnapshot(providerId: UsageProviderId): ProviderRateLimits {
  return {
    provider: providerId,
    session: null,
    weekly: null,
    ...(providerId === 'opencode-go' ? { monthly: null } : {}),
    // Bucket-backed providers need bucket-shaped pending skeletons to avoid layout changes on their first reading.
    ...(providerId === 'cursor' ? { buckets: [] } : {}),
    updatedAt: 0,
    error: null,
    status: 'fetching'
  }
}

export function getVisibleUsageProvider(
  providerId: UsageProviderId,
  provider: ProviderRateLimits | null | undefined,
  settings: Partial<UsageProviderSettings> | null | undefined
): ProviderRateLimits | null {
  if (isProviderConfigured(provider)) {
    return provider
  }
  if (!hasUsageProviderSettingsForProvider(providerId, settings)) {
    return null
  }
  return provider ?? createPendingProviderSnapshot(providerId)
}

export function isUsageEmptyState(
  providers: UsageProviderSnapshots,
  settings: Partial<UsageProviderSettings> | null | undefined
): boolean {
  // Wait for settings hydration before offering setup that could contradict saved accounts.
  if (!settings) {
    return false
  }
  // System-default Claude/Codex have no saved account row; wait for snapshots before proposing setup.
  if (
    isProviderSnapshotPending(providers.claude) ||
    isProviderSnapshotPending(providers.codex) ||
    isProviderSnapshotPending(providers.opencodeGo) ||
    isProviderSnapshotPending(providers.kimi) ||
    (providers.kimchi != null && isProviderSnapshotPending(providers.kimchi)) ||
    isProviderSnapshotPending(providers.minimax) ||
    isProviderSnapshotPending(providers.grok) ||
    isProviderSnapshotPending(providers.cursor) ||
    (providers.antigravity !== undefined &&
      providers.antigravity !== null &&
      isProviderSnapshotPending(providers.antigravity)) ||
    (providers.zcode !== undefined && isProviderSnapshotPending(providers.zcode)) ||
    (providers.muse !== undefined && isProviderSnapshotPending(providers.muse))
  ) {
    return false
  }
  return (
    !hasUsageProviderSettings(settings) &&
    !isProviderConfigured(providers.claude) &&
    !isProviderConfigured(providers.codex) &&
    !isProviderConfigured(providers.opencodeGo) &&
    !isProviderConfigured(providers.kimi) &&
    !isProviderConfigured(providers.kimchi) &&
    !isProviderConfigured(providers.minimax) &&
    !isProviderConfigured(providers.grok) &&
    !isProviderConfigured(providers.antigravity) &&
    !isProviderConfigured(providers.cursor) &&
    !isProviderConfigured(providers.zcode) &&
    !isProviderConfigured(providers.muse)
  )
}

export function isAnyUsageProviderFetching(providers: UsageProviderSnapshots): boolean {
  return [
    providers.claude,
    providers.codex,
    providers.opencodeGo,
    providers.kimi,
    providers.kimchi,
    providers.antigravity,
    providers.minimax,
    providers.grok,
    providers.cursor,
    providers.zcode,
    providers.muse
  ].some((provider) => provider?.status === 'fetching')
}

export type AntigravityStatusBarToggleState = {
  remoteOwned: boolean
  antigravityUsageEnabled: boolean
  itemVisible: boolean
}

export type AntigravityStatusBarToggleAction = 'toggle-item' | 'request-enable' | 'disable-and-hide'

// Remote hosts enforce their own opt-in; local workspaces require this device's opt-in too.
export function isAntigravityStatusBarToggleChecked({
  remoteOwned,
  antigravityUsageEnabled,
  itemVisible
}: AntigravityStatusBarToggleState): boolean {
  return (remoteOwned || antigravityUsageEnabled) && itemVisible
}

// Remote visibility toggles never mutate local polling; hiding locally also stops local polling.
export function getAntigravityStatusBarToggleAction({
  remoteOwned,
  antigravityUsageEnabled,
  itemVisible
}: AntigravityStatusBarToggleState): AntigravityStatusBarToggleAction {
  if (remoteOwned) {
    return 'toggle-item'
  }
  if (!antigravityUsageEnabled) {
    return 'request-enable'
  }
  return itemVisible ? 'disable-and-hide' : 'toggle-item'
}
