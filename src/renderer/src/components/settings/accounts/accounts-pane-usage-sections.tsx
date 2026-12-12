import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsCopilotSearchEntries } from './accounts-copilot-search'
import { getAccountsDeepSeekBalanceRowSearchEntry } from './accounts-deepseek-search'
import {
  getAccountsGrokSearchEntries,
  getAccountsCursorSearchEntries,
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsZcodePlanSearchEntries
} from './accounts-search'
import { GrokAccountsSection } from './providers/GrokAccountsSection'
import { CopilotAccountsSection } from './providers/CopilotAccountsSection'
import { CursorAccountsSection } from './providers/CursorAccountsSection'
import { RemoteCliUsageAccountsSection } from './providers/RemoteCliUsageAccountsSection'
import { DeepSeekAccountsSection } from './usage/DeepSeekAccountsSection'
import { MiniMaxAccountsSection } from './usage/MiniMaxAccountsSection'
import { ZcodePlanAccountsSection } from './usage/ZcodePlanAccountsSection'
import type { UsageCredentialHost } from './usage/usage-credential-host'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'

export function renderAccountsUsageSections(options: {
  searchQuery: string
  accountOwnerKey: string
  isRemoteAccountScope: boolean
  readsOwnerLocalAccounts: boolean
  remoteCliUsage?: {
    environmentId: string
    hostLabel: string
    rateLimits: RateLimitState | null
    loaded: boolean
    onRefreshed: (provider: 'grok' | 'cursor' | 'copilot', next: RateLimitState | null) => void
  } | null
  usageCredentialHost: UsageCredentialHost
  /** Whether the remote label is the environment's real name, not the prose fallback. */
  usageCredentialHostNamed: boolean
  usageHostSettings: UsageHostSettingsModel
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): { cli: (React.JSX.Element | null)[]; credentials: (React.JSX.Element | null)[] } {
  const {
    searchQuery,
    accountOwnerKey,
    isRemoteAccountScope,
    readsOwnerLocalAccounts,
    remoteCliUsage,
    usageCredentialHost,
    usageCredentialHostNamed,
    usageHostSettings,
    miniMaxRateLimits,
    deepSeekRateLimits,
    recordFeatureInteraction
  } = options

  function cliSection(
    provider: 'grok' | 'cursor' | 'copilot',
    local: React.JSX.Element
  ): React.JSX.Element | null {
    if (readsOwnerLocalAccounts) {
      return local
    }
    if (!remoteCliUsage) {
      return null
    }
    return (
      <RemoteCliUsageAccountsSection
        key={`${provider}:${accountOwnerKey}`}
        provider={provider}
        environmentId={remoteCliUsage.environmentId}
        hostLabel={remoteCliUsage.hostLabel}
        usage={remoteCliUsage.rateLimits?.[provider] ?? null}
        authConfigured={remoteCliUsage.rateLimits?.[`${provider}AuthConfigured`] === true}
        loaded={remoteCliUsage.loaded}
        onRefreshed={(next) => remoteCliUsage.onRefreshed(provider, next)}
      />
    )
  }
  return {
    cli: [
      matchesSettingsSearch(searchQuery, getAccountsGrokSearchEntries())
        ? cliSection('grok', <GrokAccountsSection key="grok" />)
        : null,
      matchesSettingsSearch(searchQuery, getAccountsCursorSearchEntries())
        ? cliSection('cursor', <CursorAccountsSection key="cursor" />)
        : null,
      matchesSettingsSearch(searchQuery, getAccountsCopilotSearchEntries())
        ? cliSection('copilot', <CopilotAccountsSection key="copilot" />)
        : null
    ],
    credentials: [
      matchesSettingsSearch(searchQuery, getAccountsMiniMaxSearchEntries()) ? (
        <MiniMaxAccountsSection
          searching={Boolean(searchQuery)}
          key={`minimax:${accountOwnerKey}`}
          host={usageCredentialHost}
          usageSettings={usageHostSettings}
          miniMaxRateLimits={isRemoteAccountScope ? null : miniMaxRateLimits}
          recordFeatureInteraction={recordFeatureInteraction}
        />
      ) : null,
      matchesSettingsSearch(searchQuery, getAccountsZcodePlanSearchEntries()) ? (
        <ZcodePlanAccountsSection
          key={`zcode:${accountOwnerKey}`}
          host={usageCredentialHost}
          usageSettings={usageHostSettings}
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
}
