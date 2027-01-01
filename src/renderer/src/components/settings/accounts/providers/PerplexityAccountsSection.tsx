import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usedSections } from '@/components/status-bar/usage/usage-headline-sections'
import { useUsageAfterReset } from '@/components/status-bar/usage/useResetCountdownClock'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AccountProvider } from '../account-provider'
import { PERPLEXITY_ACCOUNTS_SECTION_ID } from './perplexity-accounts-search'
import { formatCompactExtraUsage } from '@/components/status-bar/usage/format-compact-extra-usage'
import { refreshRemoteCliUsage } from './RemoteCliUsageAccountsSection'

const PERPLEXITY_USAGE_URL = 'https://www.perplexity.ai/account/usage'

/** Status derives from the usage reading itself; the CLI keeps the sign-in. */
export function PerplexityAccountsSection({
  remote
}: {
  remote?: {
    environmentId: string
    rateLimits: RateLimitState | null
    onRefreshed: (provider: 'perplexity', next: RateLimitState | null) => void
  } | null
}): React.JSX.Element {
  const t = useTranslate()
  const usage = useAppStoreKeyWhen(
    !remote,
    'rateLimits',
    (limits) => limits.perplexity ?? null,
    remote?.rateLimits?.perplexity ?? null
  )
  const { limits: drawnUsage } = useUsageAfterReset(usage)
  const [refreshing, setRefreshing] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const handleRefreshUsage = (): void => {
    setRefreshing(true)
    const finish = (): void => setRefreshing(false)
    if (remote) {
      void refreshRemoteCliUsage({
        environmentId: remote.environmentId,
        isActive: () => mounted.current,
        onRefreshed: (next) => remote.onRefreshed('perplexity', next),
        onFinished: finish
      })
    } else {
      void appStoreActions.refreshRateLimits().finally(finish)
    }
  }

  const sections = drawnUsage ? usedSections(drawnUsage, t) : []
  const credits = formatCompactExtraUsage(drawnUsage?.extraUsage, t)
  const missing = usage?.usageMetadata?.failureKind === 'missing-credentials'
  const loading = usage == null || (usage.status === 'fetching' && sections.length === 0)
  const disabled = usage?.status === 'unavailable' && !usage.updatedAt
  const signedIn = usage?.status === 'ok'
  const status = loading
    ? t('accounts.perplexity.loading', 'Loading…')
    : disabled
      ? t(
          'accounts.perplexity.disabled',
          'Usage tracking is off. Enable Perplexity and its status bar item to see usage.'
        )
      : signedIn
        ? t('accounts.perplexity.signedIn', 'Signed in')
        : missing
          ? t(
              'accounts.perplexity.signInHint',
              'Not signed in. Run perplexity login on the host, then refresh usage.'
            )
          : usage.error
  return (
    <AccountProvider
      id={PERPLEXITY_ACCOUNTS_SECTION_ID}
      usageOnly
      name="Perplexity"
      limits={missing ? null : usage}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="perplexity" size={16} />
          {t('accounts.perplexity.title', 'Perplexity')}
        </span>
      }
      description={t(
        'accounts.perplexity.description',
        'Shows your subscription quota using the same sign-in as the perplexity CLI.'
      )}
      action={
        <a
          href={PERPLEXITY_USAGE_URL}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('accounts.perplexity.usagePage', 'Usage and billing')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <p
          className={cn(
            'min-w-0 flex-1 text-xs',
            signedIn
              ? 'font-medium'
              : usage?.status === 'error'
                ? 'text-destructive'
                : 'text-muted-foreground'
          )}
        >
          {status}
        </p>
        <Button
          variant="outline"
          size="xs"
          disabled={refreshing || disabled}
          onClick={handleRefreshUsage}
          className="shrink-0"
        >
          {refreshing ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {t('accounts.perplexity.refresh', 'Refresh usage')}
        </Button>
      </div>
      {sections.length > 0 || credits ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-xs">
          {sections.map(({ label, window }) => (
            <span key={label} className="flex items-center gap-2">
              <span className="font-medium">{label}</span>
              <Badge variant="secondary">
                {t('accounts.perplexity.used', '{{percent}}% used', {
                  percent: Math.round(window.usedPercent)
                })}
              </Badge>
            </span>
          ))}
          {credits ? <Badge variant="secondary">{credits}</Badge> : null}
        </div>
      ) : null}
    </AccountProvider>
  )
}
