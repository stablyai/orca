import { useState, useRef, useEffect } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { refreshRemoteCliUsage } from './RemoteCliUsageAccountsSection'
import { appStoreActions } from '@/store/actions'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { formatBareUsagePercentage } from '../../../status-bar/usage/usage-percentage-label'
import { useUsageAfterReset } from '../../../status-bar/usage/useResetCountdownClock'
import { AccountProvider } from '../account-provider'
import { MISTRAL_VIBE_ACCOUNTS_SECTION_ID } from './mistral-vibe-accounts-search'

const VIBE_DOCS_URL = 'https://github.com/mistralai/mistral-vibe'

type Translate = ReturnType<typeof useTranslate>

function credentialSourceLabel(source: string | undefined, t: Translate): string | null {
  switch (source) {
    case 'env':
      return t('accounts.mistralVibe.source.env', 'API key from MISTRAL_API_KEY')
    case 'dotenv':
      return t('accounts.mistralVibe.source.dotenv', 'API key from the Vibe .env file')
    case 'keyring':
      return t('accounts.mistralVibe.source.keyring', 'API key saved by Vibe in the system keyring')
    case 'oidc':
      return t('accounts.mistralVibe.source.oidc', 'Vibe browser sign-in')
    case undefined:
    default:
      return null
  }
}

/** Status derives from the usage reading itself; the credential never leaves main. */
export function MistralVibeAccountsSection({
  remote
}: {
  remote?: {
    environmentId: string
    rateLimits: RateLimitState | null
    onRefreshed: (provider: 'mistral-vibe', next: RateLimitState | null) => void
  } | null
}): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usage = useAppStoreKeyWhen(
    !remote,
    'rateLimits',
    (limits) => limits.mistralVibe,
    remote?.rateLimits?.mistralVibe ?? null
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
        onRefreshed: (next) => remote.onRefreshed('mistral-vibe', next),
        onFinished: finish
      })
    } else {
      void appStoreActions.refreshRateLimits().finally(finish)
    }
  }

  const monthly = drawnUsage?.monthly
  const source = credentialSourceLabel(usage?.usageMetadata?.credentialSource, t)
  const missing = usage?.usageMetadata?.failureKind === 'missing-credentials'
  const loading = usage == null || (usage.status === 'fetching' && !monthly)
  const disabled = usage?.status === 'unavailable' && !usage.updatedAt
  const healthy = usage?.status === 'ok'
  return (
    <AccountProvider
      id={MISTRAL_VIBE_ACCOUNTS_SECTION_ID}
      usageOnly
      name="Mistral Vibe"
      limits={missing ? null : usage}
      configured={!!source}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="mistral-vibe" size={16} />
          {t('accounts.mistralVibe.title', 'Mistral Vibe')}
        </span>
      }
      description={t(
        'accounts.mistralVibe.description',
        'Shows your monthly Vibe Code budget using the same sign-in as the vibe CLI.'
      )}
      action={
        <a
          href={VIBE_DOCS_URL}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('accounts.mistralVibe.docs', 'Vibe CLI docs')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            healthy ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-1">
          {loading ? (
            <p className="text-xs text-muted-foreground">
              {t('accounts.mistralVibe.loading', 'Loading…')}
            </p>
          ) : disabled ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'accounts.mistralVibe.disabled',
                'Usage tracking is off. Enable Mistral Vibe and its status bar item to see usage.'
              )}
            </p>
          ) : healthy ? (
            <p className="truncate text-xs font-medium">
              {t('accounts.mistralVibe.signedIn', 'Signed in')}
            </p>
          ) : missing ? (
            <>
              <p className="text-xs font-medium">
                {t('accounts.mistralVibe.notSignedIn', 'Not signed in to Mistral Vibe')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'accounts.mistralVibe.signInHint',
                  'Run vibe and sign in or set MISTRAL_API_KEY on the host, then refresh usage.'
                )}
              </p>
            </>
          ) : (
            <p
              className={cn(
                'text-xs',
                usage.status === 'error' ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {usage.error}
            </p>
          )}
          {source && <p className="text-xs text-muted-foreground">{source}</p>}
        </div>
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
          {t('accounts.mistralVibe.refresh', 'Refresh usage')}
        </Button>
      </div>

      {monthly ? (
        <div className="flex flex-wrap items-center gap-2 py-3 text-xs">
          <span className="font-medium">
            {t('accounts.mistralVibe.monthlyTitle', 'Monthly budget used')}
          </span>
          <Badge variant="secondary">
            {formatBareUsagePercentage(monthly.usedPercent, display, t)}
          </Badge>
          {monthly.resetDescription ? (
            <span className="text-muted-foreground">
              {t('accounts.mistralVibe.resets', 'Resets {{when}}', {
                when: monthly.resetDescription
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </AccountProvider>
  )
}
