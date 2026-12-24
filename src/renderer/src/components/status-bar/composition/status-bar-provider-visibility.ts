import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { isNexusVisibleForSettings } from './fireworks-nexus-visibility'

export type UsageProviderSettings = Pick<
  GlobalSettings,
  | 'codexManagedAccounts'
  | 'claudeManagedAccounts'
  | 'opencodeSessionCookie'
  | 'geminiCliOAuthEnabled'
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
  copilotAuthConfigured: boolean
  deepseekApiKeyConfigured?: boolean
  fireworksNexusConfigured?: boolean
  // Derived in the status bar from PATH detection, saved accounts, or remote sign-out status.
  antigravityConfigured?: boolean
}

type UsageProviderSnapshots = {
  claude: ProviderRateLimits | null | undefined
  codex: ProviderRateLimits | null | undefined
  gemini: ProviderRateLimits | null | undefined
  opencodeGo: ProviderRateLimits | null | undefined
  kimi: ProviderRateLimits | null | undefined
  minimax: ProviderRateLimits | null | undefined
  grok: ProviderRateLimits | null | undefined
  antigravity?: ProviderRateLimits | null
  cursor: ProviderRateLimits | null | undefined
  copilot?: ProviderRateLimits | null
  zcode?: ProviderRateLimits | null
  muse?: ProviderRateLimits | null
  deepseek?: ProviderRateLimits | null
  mistralVibe?: ProviderRateLimits | null
  fireworksNexus?: ProviderRateLimits | null
}

type UsageProviderId = ProviderRateLimits['provider']

function isProviderSnapshotPending(provider: ProviderRateLimits | null | undefined): boolean {
  return provider == null || (provider.status === 'fetching' && !hasUsageData(provider))
}

// Hide unavailable/unproven snapshots; retain configured providers through transient errors to avoid flicker.
export function isProviderConfigured(
  provider: ProviderRateLimits | null | undefined
): provider is ProviderRateLimits {
  // Older main processes may omit newer provider keys during HMR.
  if (provider == null) {
    return false
  }
  // A failed keyring probe alone doesn't establish a Vibe account.
  if (
    provider.provider === 'mistral-vibe' &&
    provider.usageMetadata?.failureKind === 'keychain-unavailable' &&
    !provider.usageMetadata.credentialSource
  ) {
    return false
  }
  // An API-key login with tracking on has today's spend to show in place of plan windows; chats
  // billing Google Cloud have that source to show.
  if (provider.status === 'unavailable') {
    return Boolean(provider.apiSpend || provider.usageMetadata?.chatBilledMethod)
  }
  // A refresh keeps the settled spend, which stays visible while it runs.
  if (provider.status === 'fetching' && !hasUsageData(provider) && !provider.apiSpend) {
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
    settings?.geminiCliOAuthEnabled === true ||
    Boolean(settings?.opencodeSessionCookie?.trim()) ||
    settings?.opencodeGoApiKeyConfigured === true ||
    settings?.minimaxCookieConfigured === true ||
    settings?.minimaxApiKeyConfigured === true ||
    settings?.grokAuthConfigured === true ||
    settings?.cursorAuthConfigured === true ||
    settings?.copilotAuthConfigured === true ||
    settings?.zcodePlanApiKeyConfigured === true ||
    settings?.deepseekApiKeyConfigured === true ||
    settings?.fireworksNexusConfigured === true ||
    settings?.antigravityConfigured === true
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
  if (providerId === 'gemini') {
    return settings.geminiCliOAuthEnabled === true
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
  if (providerId === 'copilot') {
    return settings.copilotAuthConfigured === true
  }
  if (providerId === 'zcode') {
    return settings.zcodePlanApiKeyConfigured === true
  }
  if (providerId === 'deepseek') {
    return settings.deepseekApiKeyConfigured === true
  }
  if (providerId === 'fireworks-nexus') {
    return settings.fireworksNexusConfigured === true
  }
  if (providerId === 'antigravity') {
    return settings.antigravityConfigured === true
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
    ...(providerId === 'gemini' || providerId === 'cursor' || providerId === 'copilot'
      ? { buckets: [] }
      : {}),
    updatedAt: 0,
    error: null,
    status: 'fetching'
  }
}

export function isAntigravityUsageConfigured(options: {
  remoteOwned: boolean
  isWslOwner: boolean
  detectedAgentIds: readonly TuiAgent[] | null
  disabledTuiAgents: readonly TuiAgent[] | undefined
  antigravity: ProviderRateLimits | null | undefined
  antigravityAccounts: readonly AntigravityAccountUsage[] | undefined
}): boolean {
  const hasAccounts = (options.antigravityAccounts?.length ?? 0) > 0
  // Chats can bill a key or gcloud with no Google account saved at all.
  const chatsBilled = Boolean(options.antigravity?.usageMetadata?.chatBilledMethod)
  if (options.remoteOwned && !options.isWslOwner) {
    // Remote hosts publish providerDisabledUsageSnapshot (unavailable, updatedAt 0, no error/metadata) when disabled.
    const remoteDisabled =
      options.antigravity?.status === 'unavailable' &&
      options.antigravity.updatedAt === 0 &&
      options.antigravity.error === null &&
      options.antigravity.usageMetadata === undefined
    if (remoteDisabled) {
      return false
    }
    return (
      hasAccounts ||
      chatsBilled ||
      options.antigravity?.usageMetadata?.failureKind === 'missing-credentials'
    )
  }
  if (!isTuiAgentEnabled('antigravity', options.disabledTuiAgents)) {
    return false
  }
  if (options.isWslOwner) {
    return hasAccounts
  }
  // If the displayed runtime proved agy is missing, do not let another runtime's PATH detection override it.
  if (options.antigravity?.usageMetadata?.failureKind === 'cli-unavailable' && !hasAccounts) {
    return false
  }
  return options.detectedAgentIds?.includes('antigravity') === true || hasAccounts || chatsBilled
}

export function buildStatusBarUsageSettings(options: {
  rateLimits: RateLimitState
  settings: GlobalSettings | null | undefined
  remoteOwned: boolean
  isWslOwner: boolean
  detectedAgentIds: readonly TuiAgent[] | null
}): Partial<UsageProviderSettings> {
  const { rateLimits, settings, remoteOwned } = options
  // Use owner-specific durable setup flags; viewer credentials cannot establish remote configuration.
  return {
    ...(remoteOwned ? {} : settings),
    minimaxCookieConfigured: rateLimits.minimaxCookieConfigured,
    minimaxApiKeyConfigured: rateLimits.minimaxApiKeyConfigured,
    opencodeGoApiKeyConfigured: rateLimits.opencodeGoApiKeyConfigured,
    grokAuthConfigured: rateLimits.grokAuthConfigured,
    cursorAuthConfigured: rateLimits.cursorAuthConfigured,
    copilotAuthConfigured: rateLimits.copilotAuthConfigured,
    zcodePlanApiKeyConfigured: rateLimits.zcodePlanApiKeyConfigured,
    deepseekApiKeyConfigured: rateLimits.deepseekApiKeyConfigured,
    fireworksNexusConfigured: rateLimits.fireworksNexusConfigured,
    antigravityConfigured: isAntigravityUsageConfigured({
      remoteOwned,
      isWslOwner: options.isWslOwner,
      detectedAgentIds: options.detectedAgentIds,
      disabledTuiAgents: settings?.disabledTuiAgents,
      antigravity: rateLimits.antigravity,
      antigravityAccounts: rateLimits.antigravityAccounts
    })
  }
}

export function getVisibleUsageProvider(
  providerId: UsageProviderId,
  provider: ProviderRateLimits | null | undefined,
  settings: Partial<UsageProviderSettings> | null | undefined
): ProviderRateLimits | null {
  if (providerId === 'fireworks-nexus' && isNexusVisibleForSettings(provider, settings)) {
    return provider ?? null
  }
  if (providerId !== 'fireworks-nexus' && isProviderConfigured(provider)) {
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
    isProviderSnapshotPending(providers.gemini) ||
    isProviderSnapshotPending(providers.opencodeGo) ||
    isProviderSnapshotPending(providers.kimi) ||
    isProviderSnapshotPending(providers.minimax) ||
    isProviderSnapshotPending(providers.grok) ||
    isProviderSnapshotPending(providers.cursor) ||
    (providers.copilot !== undefined && isProviderSnapshotPending(providers.copilot)) ||
    (providers.antigravity !== undefined &&
      providers.antigravity !== null &&
      isProviderSnapshotPending(providers.antigravity)) ||
    (providers.zcode !== undefined && isProviderSnapshotPending(providers.zcode)) ||
    (providers.muse !== undefined && isProviderSnapshotPending(providers.muse)) ||
    (providers.deepseek !== undefined && isProviderSnapshotPending(providers.deepseek)) ||
    (providers.mistralVibe !== undefined && isProviderSnapshotPending(providers.mistralVibe)) ||
    (providers.fireworksNexus !== undefined && isProviderSnapshotPending(providers.fireworksNexus))
  ) {
    return false
  }
  return (
    !hasUsageProviderSettings(settings) &&
    !isProviderConfigured(providers.claude) &&
    !isProviderConfigured(providers.codex) &&
    !isProviderConfigured(providers.gemini) &&
    !isProviderConfigured(providers.opencodeGo) &&
    !isProviderConfigured(providers.kimi) &&
    !isProviderConfigured(providers.minimax) &&
    !isProviderConfigured(providers.grok) &&
    !isProviderConfigured(providers.antigravity) &&
    !isProviderConfigured(providers.cursor) &&
    !isProviderConfigured(providers.copilot) &&
    !isProviderConfigured(providers.zcode) &&
    !isProviderConfigured(providers.muse) &&
    !isProviderConfigured(providers.deepseek) &&
    !isProviderConfigured(providers.mistralVibe) &&
    !isNexusVisibleForSettings(providers.fireworksNexus, settings)
  )
}

export function isAnyUsageProviderFetching(providers: UsageProviderSnapshots): boolean {
  return [
    providers.claude,
    providers.codex,
    providers.opencodeGo,
    providers.kimi,
    providers.antigravity,
    providers.minimax,
    providers.grok,
    providers.cursor,
    providers.copilot,
    providers.zcode,
    providers.muse,
    providers.deepseek,
    providers.mistralVibe,
    providers.fireworksNexus
  ].some((provider) => provider?.status === 'fetching')
}
