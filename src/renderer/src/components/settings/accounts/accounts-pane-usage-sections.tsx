import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsCopilotSearchEntries } from './accounts-copilot-search'
import { getAccountsDeepSeekBalanceRowSearchEntry } from './accounts-deepseek-search'
import {
  getAccountsCursorSearchEntries,
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsMuseSearchEntries,
  getAccountsZcodePlanSearchEntries
} from './accounts-search'
import { CopilotAccountsSection } from './providers/CopilotAccountsSection'
import { CursorAccountsSection } from './providers/CursorAccountsSection'
import { RemoteCliUsageAccountsSection } from './providers/RemoteCliUsageAccountsSection'
import { MuseAccountsSection } from './providers/MuseAccountsSection'
import { DeepSeekAccountsSection } from './usage/DeepSeekAccountsSection'
import { MiniMaxAccountsSection } from './usage/MiniMaxAccountsSection'
import { ZcodePlanAccountsSection } from './usage/ZcodePlanAccountsSection'
import type { UsageCredentialHost } from './usage/usage-credential-host'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'

export function renderAccountsUsageSections(options: {
  searchQuery: string
  accountOwnerKey: string
  isRemoteAccountScope: boolean
  readsOwnerGrokCursor: boolean
  remoteCliUsage?: {
    environmentId: string
    hostLabel: string
    rateLimits: RateLimitState | null
    loaded: boolean
    onRefreshed: (provider: 'cursor' | 'copilot', next: RateLimitState | null) => void
  } | null
  usageCredentialHost: UsageCredentialHost
  /** Whether the remote label is the environment's real name, not the prose fallback. */
  usageCredentialHostNamed: boolean
  usageHostSettings: UsageHostSettingsModel
  settings: GlobalSettings
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void> | void
  scopeEnvironmentId: string | null
  miniMaxRateLimits: RateLimitState['minimax']
  ownerUsage: { environmentId: string; rateLimits?: RateLimitState | null } | null
  museRateLimits: RateLimitState['muse']
  onRemoteMuseRefreshed?: () => void
  deepSeekRateLimits: RateLimitState['deepseek']
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): (React.JSX.Element | null)[] {
  const {
    searchQuery,
    accountOwnerKey,
    isRemoteAccountScope,
    readsOwnerGrokCursor,
    remoteCliUsage,
    usageCredentialHost,
    usageCredentialHostNamed,
    usageHostSettings,
    settings,
    updateSettingsOrThrow,
    scopeEnvironmentId,
    miniMaxRateLimits,
    ownerUsage,
    museRateLimits,
    onRemoteMuseRefreshed,
    deepSeekRateLimits,
    recordFeatureInteraction
  } = options
  const ownerUsageRateLimits =
    scopeEnvironmentId && ownerUsage?.environmentId === scopeEnvironmentId
      ? (ownerUsage.rateLimits ?? null)
      : null
  const scopedMuseRateLimits = isRemoteAccountScope
    ? (ownerUsageRateLimits?.muse ?? null)
    : museRateLimits

  return [
    matchesSettingsSearch(searchQuery, getAccountsMiniMaxSearchEntries()) ? (
      <MiniMaxAccountsSection
        key={`minimax:${accountOwnerKey}`}
        host={usageCredentialHost}
        usageSettings={usageHostSettings}
        miniMaxRateLimits={isRemoteAccountScope ? null : miniMaxRateLimits}
        recordFeatureInteraction={recordFeatureInteraction}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsCursorSearchEntries()) ? (
      readsOwnerGrokCursor ? (
        <CursorAccountsSection key="cursor" />
      ) : remoteCliUsage ? (
        <RemoteCliUsageAccountsSection
          key={`cursor:${accountOwnerKey}`}
          provider="cursor"
          environmentId={remoteCliUsage.environmentId}
          hostLabel={remoteCliUsage.hostLabel}
          usage={remoteCliUsage.rateLimits?.cursor ?? null}
          authConfigured={remoteCliUsage.rateLimits?.cursorAuthConfigured === true}
          loaded={remoteCliUsage.loaded}
          onRefreshed={(next) => remoteCliUsage.onRefreshed('cursor', next)}
        />
      ) : null
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsCopilotSearchEntries()) ? (
      readsOwnerGrokCursor ? (
        <CopilotAccountsSection key="copilot" />
      ) : remoteCliUsage ? (
        <RemoteCliUsageAccountsSection
          key={`copilot:${accountOwnerKey}`}
          provider="copilot"
          environmentId={remoteCliUsage.environmentId}
          hostLabel={remoteCliUsage.hostLabel}
          usage={remoteCliUsage.rateLimits?.copilot ?? null}
          authConfigured={remoteCliUsage.rateLimits?.copilotAuthConfigured === true}
          loaded={remoteCliUsage.loaded}
          onRefreshed={(next) => remoteCliUsage.onRefreshed('copilot', next)}
        />
      ) : null
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsZcodePlanSearchEntries()) ? (
      <ZcodePlanAccountsSection
        key={`zcode:${accountOwnerKey}`}
        host={usageCredentialHost}
        usageSettings={usageHostSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsMuseSearchEntries()) ? (
      <MuseAccountsSection
        key={`muse:${accountOwnerKey}`}
        settings={settings}
        updateSettingsOrThrow={updateSettingsOrThrow}
        scopeEnvironmentId={scopeEnvironmentId}
        museRateLimits={scopedMuseRateLimits}
        onRemoteRefreshed={onRemoteMuseRefreshed}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, [
      ...getAccountsDeepSeekSearchEntries(),
      getAccountsDeepSeekBalanceRowSearchEntry()
    ]) ? (
      <DeepSeekAccountsSection
        key={`deepseek:${accountOwnerKey}`}
        host={usageCredentialHost}
        hostNamed={usageCredentialHostNamed}
        deepseekRateLimits={deepSeekRateLimits}
      />
    ) : null
  ]
}
