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
import { RemoteCliUsageAccountsSection } from './providers/RemoteCliUsageAccountsSection'
import { DeepSeekAccountsSection } from './usage/DeepSeekAccountsSection'
import { MiniMaxAccountsSection } from './usage/MiniMaxAccountsSection'
import { XiaomiMimoAccountsSection } from './usage/XiaomiMimoAccountsSection'
import { ZcodePlanAccountsSection } from './usage/ZcodePlanAccountsSection'
import { getAccountsXiaomiMimoSearchEntries } from './xiaomi-mimo-accounts-search'
import type { UsageCredentialHost } from './usage/usage-credential-host'
import type { UsageHostSettingsModel } from './usage/use-usage-host-settings'
import { useAppStoreKey } from '@/store/use-app-store-keys'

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
      provider: 'cursor' | 'copilot' | 'mistral-vibe',
      next: RateLimitState | null
    ) => void
  } | null
  usageCredentialHost: UsageCredentialHost
  /** Whether the remote label is the environment's real name, not the prose fallback. */
  usageCredentialHostNamed: boolean
  usageHostSettings: UsageHostSettingsModel
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  xiaomiMimoRateLimits: RateLimitState['xiaomiMimo']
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
    xiaomiMimoRateLimits,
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
    ) : null,
    matchesSettingsSearch(searchQuery, getAccountsXiaomiMimoSearchEntries()) ? (
      <SettingsSearchScope
        key={`xiaomi-mimo:${accountOwnerKey}`}
        entries={getAccountsXiaomiMimoSearchEntries()}
      >
        <XiaomiMimoAccountsSection
          host={usageCredentialHost}
          hostNamed={usageCredentialHostNamed}
          xiaomiMimoRateLimits={xiaomiMimoRateLimits}
        />
      </SettingsSearchScope>
    ) : null
  ]
}

type AccountsUsageSectionsProps = Omit<
  Parameters<typeof renderAccountsUsageSections>[0],
  'miniMaxRateLimits' | 'deepSeekRateLimits' | 'xiaomiMimoRateLimits'
> & { remoteRateLimits: RateLimitState | null }

export function AccountsUsageSections(props: AccountsUsageSectionsProps) {
  const { remoteRateLimits, isRemoteAccountScope, ...rest } = props
  const miniMaxRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.minimax)
  const deepSeekRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.deepseek)
  const xiaomiMimoRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.xiaomiMimo)
  return (
    <>
      {renderAccountsUsageSections({
        ...rest,
        isRemoteAccountScope,
        miniMaxRateLimits: isRemoteAccountScope
          ? (remoteRateLimits?.minimax ?? null)
          : miniMaxRateLimits,
        deepSeekRateLimits: isRemoteAccountScope
          ? (remoteRateLimits?.deepseek ?? null)
          : deepSeekRateLimits,
        xiaomiMimoRateLimits: isRemoteAccountScope
          ? (remoteRateLimits?.xiaomiMimo ?? null)
          : xiaomiMimoRateLimits
      })}
    </>
  )
}
