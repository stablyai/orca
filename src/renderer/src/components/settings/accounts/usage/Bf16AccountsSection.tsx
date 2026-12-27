import { ExternalLink } from 'lucide-react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Bf16Icon } from '@/components/status-bar/accounts/provider-icons'
import { PrepaidBalanceDetails } from '@/components/status-bar/usage/PrepaidBalanceDetails'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import {
  ACCOUNTS_BF16_SECTION_ID,
  getAccountsBf16BalanceRowSearchEntry
} from '../accounts-bf16-search'
import { Bf16ApiKeyField } from './Bf16ApiKeyField'
import { Bf16StatusRow } from './Bf16StatusRow'
import { bf16StatusCopy } from './bf16-status-copy'
import { useBf16Credentials } from './use-bf16-credentials'
import type { UsageCredentialHost } from './usage-credential-host'

const BF16_API_KEYS_URL = 'https://bf16.ai/docs/api-keys'

export function Bf16AccountsSection({
  host,
  hostNamed,
  bf16RateLimits
}: {
  host: UsageCredentialHost
  /** False when host.label is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  bf16RateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const credentials = useBf16Credentials(bf16RateLimits?.updatedAt, host.owner)
  const { status, access } = credentials
  const webClient = isWebClientLocation()
  const credentialEditable = !webClient && access === 'ready'
  const detailsUnavailable = webClient || status?.detailsUnavailable === true
  const apiKeyConfigured = status?.apiKeyConfigured === true
  const envKeyConfigured = status?.envKeyConfigured === true
  const configured = apiKeyConfigured || envKeyConfigured
  const balance = bf16RateLimits?.prepaidBalance ?? null
  const balanceError = bf16RateLimits?.status === 'error' ? (bf16RateLimits.error ?? null) : null

  return (
    <AccountProvider
      id={ACCOUNTS_BF16_SECTION_ID}
      usageOnly
      name="bf16.ai"
      limits={bf16RateLimits}
      configured={configured}
      title={
        <span className="flex items-center gap-2">
          <Bf16Icon size={16} />
          {t('auto.components.settings.Bf16AccountsSection.title', 'bf16.ai')}
        </span>
      }
      description={t(
        'auto.components.settings.Bf16AccountsSection.subtitle',
        'Track your bf16.ai prepaid USD balance in the status bar and on mobile.'
      )}
      action={
        <a
          href={BF16_API_KEYS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.Bf16AccountsSection.consoleLink', 'API keys docs')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <Bf16StatusRow
        copy={bf16StatusCopy({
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
            'auto.components.settings.Bf16AccountsSection.hostOnly',
            'Change the bf16.ai API key in the desktop app on the computer running Orca.'
          )}
        </p>
      ) : null}

      <Bf16ApiKeyField
        host={host}
        hostNamed={hostNamed}
        credentials={credentials}
        credentialEditable={credentialEditable}
        detailsUnavailable={detailsUnavailable}
      />

      {balance ? (
        <SearchableSetting {...getAccountsBf16BalanceRowSearchEntry()} className="py-3 text-xs">
          <PrepaidBalanceDetails balance={balance} />
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
