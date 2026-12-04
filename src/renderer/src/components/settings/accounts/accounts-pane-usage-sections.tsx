import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsCopilotSearchEntries } from './accounts-copilot-search'
import {
  getAccountsCursorSearchEntries,
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries
} from './accounts-search'
import { getAccountsZcodePlanSearchEntries } from './accounts-zcode-plan-search'
import { CopilotAccountsSection } from './providers/CopilotAccountsSection'
import { CursorAccountsSection } from './providers/CursorAccountsSection'
import { DeepSeekAccountsSection } from './usage/DeepSeekAccountsSection'
import { MiniMaxAccountsSection } from './usage/MiniMaxAccountsSection'
import { ZcodePlanAccountsSection } from './usage/ZcodePlanAccountsSection'
import {
  renderCommandCodeAccountsSection,
  type OwnerUsageSnapshot
} from './usage/CommandCodeAccountsSection'
import type { UsageCredentialHost } from './usage/usage-credential-host'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'

export function renderAccountsUsageSections(options: {
  searchQuery: string
  accountOwnerKey: string
  isRemoteAccountScope: boolean
  readsOwnerGrokCursor: boolean
  usageCredentialHost: UsageCredentialHost
  usageHostSettings: UsageHostSettingsModel
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  ownerUsage: OwnerUsageSnapshot
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): (React.JSX.Element | null)[] {
  const {
    searchQuery,
    accountOwnerKey,
    isRemoteAccountScope,
    readsOwnerGrokCursor,
    usageCredentialHost,
    usageHostSettings,
    miniMaxRateLimits,
    deepSeekRateLimits,
    ownerUsage,
    recordFeatureInteraction
  } = options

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
    readsOwnerGrokCursor && matchesSettingsSearch(searchQuery, getAccountsCursorSearchEntries()) ? (
      <CursorAccountsSection key="cursor" />
    ) : null,
    readsOwnerGrokCursor &&
    matchesSettingsSearch(searchQuery, getAccountsCopilotSearchEntries()) ? (
      <CopilotAccountsSection key="copilot" />
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsZcodePlanSearchEntries()) ? (
      <ZcodePlanAccountsSection
        key={`zcode:${accountOwnerKey}`}
        host={usageCredentialHost}
        usageSettings={usageHostSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsDeepSeekSearchEntries()) ? (
      <DeepSeekAccountsSection
        key={`deepseek:${accountOwnerKey}`}
        host={usageCredentialHost}
        deepseekRateLimits={deepSeekRateLimits}
      />
    ) : null,
    renderCommandCodeAccountsSection(searchQuery, accountOwnerKey, usageCredentialHost, ownerUsage)
  ]
}
