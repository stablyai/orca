import { useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '#shared/agent-usage/display/currency-format'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { AccountProvider } from '../account-provider'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { PrepaidBalanceDetails } from '../../../status-bar/usage/PrepaidBalanceDetails'
import {
  ACCOUNTS_RADIUS_SECTION_ID,
  getAccountsRadiusBalanceRowSearchEntry
} from '../accounts-radius-search'
import type { UsageCredentialHost } from './usage-credential-host'

const RADIUS_DOCS_URL = 'https://radius.pi.dev'

function radiusStatusCopy(
  reading: ProviderRateLimits | null,
  host: UsageCredentialHost,
  t: Translate
): { title: string; help: string } {
  if (reading?.usageMetadata?.failureKind === 'missing-credentials') {
    return {
      title: t('auto.components.settings.RadiusAccountsSection.signIn', 'Sign in to Radius in Pi'),
      help: t(
        'auto.components.settings.RadiusAccountsSection.signInHelp',
        'Run pi /login radius on the computer running Orca, then refresh. Orca reads Pi’s saved login and never refreshes it.'
      )
    }
  }
  if (reading?.usageMetadata?.failureKind === 'stale-token') {
    return {
      title: t('auto.components.settings.RadiusAccountsSection.expired', 'Sign-in expired'),
      help: t(
        'auto.components.settings.RadiusAccountsSection.expiredHelp',
        'Run Pi once so it refreshes the Radius login, then refresh the balance. Orca does not rotate Pi’s tokens.'
      )
    }
  }
  if (reading?.status === 'error' && reading.error) {
    return {
      title: t('auto.components.settings.RadiusAccountsSection.error', 'Balance unavailable'),
      help: reading.error
    }
  }
  if (reading && hasUsageData(reading)) {
    return {
      title: t(
        'auto.components.settings.RadiusAccountsSection.usingPi',
        'Using Pi’s Radius sign-in'
      ),
      help:
        host.label === null
          ? t(
              'auto.components.settings.RadiusAccountsSection.usingPiHelp',
              'Read from ~/.pi/agent/auth.json and sent only to the Radius gateway. Pi owns the login and its refresh.'
            )
          : t(
              'auto.components.settings.RadiusAccountsSection.usingPiOnHostHelp',
              'Read on the remote server from Pi’s auth.json and sent from there only to the Radius gateway.'
            )
    }
  }
  return {
    title: t('auto.components.settings.RadiusAccountsSection.noReading', 'No Radius reading yet'),
    help: t(
      'auto.components.settings.RadiusAccountsSection.noReadingHelp',
      'Orca reads Pi’s Radius sign-in the next time usage refreshes.'
    )
  }
}

export function RadiusAccountsSection({
  host,
  radiusRateLimits
}: {
  host: UsageCredentialHost
  radiusRateLimits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [refreshing, setRefreshing] = useState(false)
  const copy = radiusStatusCopy(radiusRateLimits, host, t)
  const balance = radiusRateLimits?.prepaidBalance ?? null
  const extra = radiusRateLimits?.extraUsage
  const monthToDate =
    extra?.unit === 'currency' && extra.enabled && extra.spent !== null
      ? formatCurrencyAmount(extra.spent, extra.currencyCode, locale)
      : null
  const configured =
    radiusRateLimits !== null &&
    radiusRateLimits.usageMetadata?.failureKind !== 'missing-credentials'
  const canRefresh = host.label === null

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    await runWithFinally(
      () => appStoreActions.refreshRadiusRateLimits(),
      () => setRefreshing(false)
    )
  }

  return (
    <AccountProvider
      id={ACCOUNTS_RADIUS_SECTION_ID}
      usageOnly
      name="Radius"
      limits={radiusRateLimits}
      configured={configured}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="pi" size={16} />
          {t('auto.components.settings.RadiusAccountsSection.title', 'Radius')}
        </span>
      }
      description={t(
        'auto.components.settings.RadiusAccountsSection.subtitle',
        'See the credit balance and month-to-date spend of the Radius account Pi is signed in to.'
      )}
      action={
        <a
          href={RADIUS_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.RadiusAccountsSection.dashboardLink', 'Open Radius')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={
            configured
              ? 'mt-0.5 size-4 shrink-0 text-foreground'
              : 'mt-0.5 size-4 shrink-0 text-muted-foreground'
          }
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-xs font-medium">{copy.title}</p>
          <p className="text-xs text-muted-foreground">{copy.help}</p>
        </div>
        {canRefresh ? (
          <Button
            variant="outline"
            size="xs"
            disabled={refreshing}
            onClick={() => void refresh()}
            className="shrink-0"
          >
            {refreshing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.settings.RadiusAccountsSection.refreshBalance', 'Refresh balance')}
          </Button>
        ) : null}
      </div>

      {balance ? (
        <SearchableSetting {...getAccountsRadiusBalanceRowSearchEntry()} className="py-3 text-xs">
          <PrepaidBalanceDetails balance={balance} />
          {monthToDate ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                'auto.components.settings.RadiusAccountsSection.spentThisMonth',
                'Spent this month {{amount}}',
                { amount: monthToDate }
              )}
            </p>
          ) : null}
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
