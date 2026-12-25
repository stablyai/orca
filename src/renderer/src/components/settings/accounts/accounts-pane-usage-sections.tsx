import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsSearchScope } from '../section-layout/settings-section-search-context'
import { getAccountsCopilotSearchEntries } from './accounts-copilot-search'
import { getAccountsDeepSeekBalanceRowSearchEntry } from './accounts-deepseek-search'
import {
  getAccountsCursorSearchEntries,
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsZcodePlanSearchEntries
} from './accounts-search'
import { CopilotAccountsSection } from './providers/CopilotAccountsSection'
import { CursorAccountsSection } from './providers/CursorAccountsSection'
import { MistralVibeAccountsSection } from './providers/MistralVibeAccountsSection'
import { getAccountsMistralVibeSearchEntries } from './providers/mistral-vibe-accounts-search'
import {
  refreshRemoteCliUsage,
  RemoteCliUsageAccountsSection
} from './providers/RemoteCliUsageAccountsSection'
import { DeepSeekAccountsSection } from './usage/DeepSeekAccountsSection'
import { MiniMaxAccountsSection } from './usage/MiniMaxAccountsSection'
import { ZcodePlanAccountsSection } from './usage/ZcodePlanAccountsSection'
import type { UsageCredentialHost } from './usage/usage-credential-host'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'

const getAccountsDeepSeekBalanceChildEntries = createLocalizedCatalog(() => [
  getAccountsDeepSeekBalanceRowSearchEntry()
])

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
    onRefreshed: (
      provider: 'cursor' | 'copilot' | 'mistral-vibe' | 'zcode',
      next: RateLimitState | null
    ) => void
  } | null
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
    remoteCliUsage,
    usageCredentialHost,
    usageCredentialHostNamed,
    usageHostSettings,
    miniMaxRateLimits,
    deepSeekRateLimits,
    recordFeatureInteraction
  } = options

  return [
    matchesSettingsSearch(searchQuery, getAccountsMiniMaxSearchEntries()) ? (
      <SettingsSearchScope
        key={`minimax:${accountOwnerKey}`}
        entries={getAccountsMiniMaxSearchEntries()}
      >
        <MiniMaxAccountsSection
          host={usageCredentialHost}
          hostNamed={usageCredentialHostNamed}
          usageSettings={usageHostSettings}
          miniMaxRateLimits={isRemoteAccountScope ? null : miniMaxRateLimits}
          recordFeatureInteraction={recordFeatureInteraction}
        />
      </SettingsSearchScope>
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsCursorSearchEntries()) ? (
      readsOwnerGrokCursor ? (
        <SettingsSearchScope key="cursor" entries={getAccountsCursorSearchEntries()}>
          <CursorAccountsSection />
        </SettingsSearchScope>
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
        <SettingsSearchScope key="copilot" entries={getAccountsCopilotSearchEntries()}>
          <CopilotAccountsSection />
        </SettingsSearchScope>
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
    (readsOwnerGrokCursor || remoteCliUsage?.rateLimits?.mistralVibe) &&
    matchesSettingsSearch(searchQuery, getAccountsMistralVibeSearchEntries()) ? (
      <MistralVibeAccountsSection key={`mistral-vibe:${accountOwnerKey}`} remote={remoteCliUsage} />
    ) : null,
    matchesSettingsSearch(
      searchQuery,
      getAccountsZcodePlanSearchEntries({
        includeCliSetup: !isWebClientLocation() && !isRemoteAccountScope
      })
    ) ? (
      <SettingsSearchScope
        key={`zcode:${accountOwnerKey}`}
        entries={getAccountsZcodePlanSearchEntries()}
      >
        <ZcodePlanAccountsSection
          host={usageCredentialHost}
          hostNamed={usageCredentialHostNamed}
          usageSettings={usageHostSettings}
          remoteUsage={
            remoteCliUsage
              ? {
                  usage: remoteCliUsage.rateLimits?.zcode ?? null,
                  plans: remoteCliUsage.rateLimits?.zcodePlans,
                  onRefresh: (isActive) =>
                    refreshRemoteCliUsage({
                      provider: 'zcode',
                      environmentId: remoteCliUsage.environmentId,
                      isActive,
                      onRefreshed: (next) => remoteCliUsage.onRefreshed('zcode', next),
                      onFinished: () => {}
                    })
                }
              : null
          }
        />
      </SettingsSearchScope>
    ) : null,
    matchesSettingsSearch(searchQuery, [
      ...getAccountsDeepSeekSearchEntries(),
      getAccountsDeepSeekBalanceRowSearchEntry()
    ]) ? (
      <SettingsSearchScope
        key={`deepseek:${accountOwnerKey}`}
        entries={getAccountsDeepSeekSearchEntries()}
        childEntries={getAccountsDeepSeekBalanceChildEntries()}
      >
        <DeepSeekAccountsSection
          host={usageCredentialHost}
          hostNamed={usageCredentialHostNamed}
          deepseekRateLimits={deepSeekRateLimits}
        />
      </SettingsSearchScope>
    ) : null
  ]
}
