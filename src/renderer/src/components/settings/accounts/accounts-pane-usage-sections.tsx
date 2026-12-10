import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsCopilotSearchEntries } from './accounts-copilot-search'
import { getAccountsKiroSearchEntries } from './accounts-kiro-search'
import { getAccountsDeepSeekBalanceRowSearchEntry } from './accounts-deepseek-search'
import {
  getAccountsCursorSearchEntries,
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsZcodePlanSearchEntries
} from './accounts-search'
import { CopilotAccountsSection } from './providers/CopilotAccountsSection'
import { KiroAccountsSection } from './providers/KiroAccountsSection'
import { CursorAccountsSection } from './providers/CursorAccountsSection'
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
  usageCredentialHost: UsageCredentialHost
  /** Whether the remote label is the environment's real name, not the prose fallback. */
  usageCredentialHostNamed: boolean
  usageHostSettings: UsageHostSettingsModel
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  recordFeatureInteraction: (feature: FeatureInteractionId) => void
}): (React.JSX.Element | null)[] {
  const {
    searchQuery,
    accountOwnerKey,
    isRemoteAccountScope,
    readsOwnerGrokCursor,
    usageCredentialHost,
    usageCredentialHostNamed,
    usageHostSettings,
    miniMaxRateLimits,
    deepSeekRateLimits,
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
    readsOwnerGrokCursor && matchesSettingsSearch(searchQuery, getAccountsKiroSearchEntries()) ? (
      <KiroAccountsSection key="kiro" />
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
