import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { ExternalLink } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import { PrepaidBalanceDetails } from '../../../status-bar/usage/PrepaidBalanceDetails'
import {
  ACCOUNTS_DEEPSEEK_SECTION_ID,
  DEEPSEEK_ROW_SEARCH_KEYWORDS,
  getAccountsDeepSeekBalanceRowSearchEntry
} from '../accounts-deepseek-search'
import { DeepSeekApiKeyField } from './DeepSeekApiKeyField'
import { DeepSeekStatusRow } from './DeepSeekStatusRow'
import { deepSeekStatusCopy } from './deepseek-status-copy'
import { useDeepSeekCredentials } from './use-deepseek-credentials'
import type { UsageCredentialHost } from './usage-credential-host'

const DEEPSEEK_API_KEYS_URL = 'https://platform.deepseek.com/api_keys'

const BALANCE_KEYWORDS = [...DEEPSEEK_ROW_SEARCH_KEYWORDS, 'prepaid balance', 'account balance']

export function DeepSeekAccountsSection({
  host,
  hostNamed,
  deepseekRateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  deepseekRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const credentials = useDeepSeekCredentials(deepseekRateLimits?.updatedAt, host.owner)
  const { status, access } = credentials
  const webClient = isWebClientLocation()
  const credentialEditable = !webClient && access === 'ready'
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const apiKeyConfigured = status?.apiKeyConfigured === true
  const envKeyConfigured = status?.envKeyConfigured === true
  const configured = apiKeyConfigured || envKeyConfigured
  const balance = deepseekRateLimits?.prepaidBalance ?? null
  const balanceError =
    deepseekRateLimits?.status === 'error' ? (deepseekRateLimits.error ?? null) : null

  return (
    <AccountProvider
      id={ACCOUNTS_DEEPSEEK_SECTION_ID}
      usageOnly
      name="DeepSeek API"
      limits={deepseekRateLimits}
      configured={configured}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="dsh" size={16} />
          {t('auto.components.settings.DeepSeekAccountsSection.title', 'DeepSeek API')}
        </span>
      }
      description={t(
        'auto.components.settings.DeepSeekAccountsSection.subtitle',
        'Track your DeepSeek API prepaid balance in the status bar and on mobile.'
      )}
      action={
        <a
          href={DEEPSEEK_API_KEYS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.DeepSeekAccountsSection.consoleLink', 'Get API key')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <DeepSeekStatusRow
        copy={deepSeekStatusCopy({
          host,
          hostNamed,
          access,
          detailsUnavailable,
          apiKeyConfigured,
          envKeyConfigured,
          t
        })}
        configured={configured}
        balanceError={balanceError}
        canRefresh={host.label === null}
      />

      {webClient ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.DeepSeekAccountsSection.hostOnly',
            'Change the DeepSeek API key in the desktop app on the computer running Orca.'
          )}
        </p>
      ) : null}

      <DeepSeekApiKeyField
        host={host}
        hostNamed={hostNamed}
        credentials={credentials}
        credentialEditable={credentialEditable}
        detailsUnavailable={detailsUnavailable}
      />

      {balance ? (
        <SearchableSetting
          {...getAccountsDeepSeekBalanceRowSearchEntry()}
          keywords={BALANCE_KEYWORDS}
          className="py-3 text-xs"
        >
          <PrepaidBalanceDetails balance={balance} />
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
