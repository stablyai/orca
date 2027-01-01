import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import type { GrokAccountStatus } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatRateLimitUserFacingError } from '#shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { UsageUpdatedAge } from '../../../status-bar/usage/provider-usage-panel'
import { formatBareUsagePercentage } from '../../../status-bar/usage/usage-percentage-label'
import { useUsageAfterReset } from '../../../status-bar/usage/useResetCountdownClock'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { AccountProvider } from '../account-provider'
import { ACCOUNTS_SECTION_IDS, getAccountsGrokSearchEntries } from '../accounts-search'
import { appStoreActions } from '@/store/actions'
const GROK_CLI_DOCS_URL = 'https://docs.x.ai/build/overview'

export function GrokAccountsSection(): React.JSX.Element {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const refreshGrokRateLimits = appStoreActions.refreshGrokRateLimits
  const grokUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.grok)
  const { limits: drawnUsage } = useUsageAfterReset(grokUsage)
  const [status, setStatus] = useState<GrokAccountStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const loadStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.grokAccounts.getStatus()
      setStatus(next)
    } catch (error) {
      console.error('Failed to load Grok account status:', error)
      setStatus({
        signedIn: false,
        email: null,
        teamId: null,
        tokenFresh: false,
        error: error instanceof Error ? error.message : 'Unable to read Grok sign-in'
      })
    } finally {
      setLoading(false)
    }
  }, [])

  // Usage refreshes can change sign-in state; reload on arrival, or on a failure that keeps the old reading.
  useEffect(() => {
    void loadStatus()
  }, [loadStatus, grokUsage?.updatedAt, grokUsage?.usageMetadata?.failureKind])

  const handleRefreshUsage = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await refreshGrokRateLimits()
      await loadStatus()
    } finally {
      setRefreshing(false)
    }
  }

  const signedIn = status?.signedIn === true
  const tokenFresh = status?.tokenFresh === true
  const usageUnsupported =
    status?.usageSupported === false || grokUsage?.usageMetadata?.unsupportedUsage === true
  // Unified billing has monthly included usage instead of weekly credits; keep its usage row visible.
  const usageIsWeekly = Boolean(drawnUsage?.weekly)
  const usageWindow = drawnUsage?.weekly ?? drawnUsage?.monthly ?? null
  // Explain unreported usage instead of hiding the row or implying healthy allowance (#15740).
  const unavailableReason =
    signedIn && !usageWindow && grokUsage?.status === 'unavailable'
      ? formatRateLimitUserFacingError(grokUsage.error, t) || null
      : null

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.grok}
      usageOnly
      name="Grok (xAI)"
      limits={grokUsage}
      configured={signedIn}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="grok" size={16} />
          {t('auto.components.settings.GrokAccountsSection.a1b2c3d4e5', 'Grok (xAI)')}
        </span>
      }
      description={t(
        'auto.components.settings.GrokAccountsSection.f6e5d4c3b2',
        'Shows weekly credit usage from your Grok CLI sign-in (session file ~/.grok/auth.json).'
      )}
      action={
        <a
          href={GROK_CLI_DOCS_URL}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.GrokAccountsSection.0d8e77bc40', 'Grok CLI docs')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            signedIn && tokenFresh ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 flex-1 space-y-1">
          {loading ? (
            <p className="text-xs text-muted-foreground">
              {t('auto.components.settings.GrokAccountsSection.ad47a33f72', 'Loading…')}
            </p>
          ) : signedIn ? (
            <>
              <p className="truncate text-xs font-medium">
                {status?.email ??
                  t('auto.components.settings.GrokAccountsSection.b2c3d4e5f6', 'Signed in')}
              </p>
              <p className="text-xs text-muted-foreground">
                {tokenFresh
                  ? t(
                      'auto.components.settings.GrokAccountsSection.b36fa2c908',
                      'Signed in. Orca reads the Grok CLI session stored on disk.'
                    )
                  : usageUnsupported
                    ? t(
                        'auto.lib.rateLimits.errors.grokSignInExpired',
                        'Grok sign-in expired — run grok on the computer running Orca; sign in if prompted. No chat message is needed.'
                      )
                    : t(
                        'auto.components.settings.GrokAccountsSection.f08c41de73',
                        'Session expired — run grok on the computer running Orca and wait for it to start. If prompted, complete sign-in, then click Refresh usage. No chat message is needed.'
                      )}
              </p>
            </>
          ) : (
            <>
              <p className="text-xs font-medium">
                {t(
                  'auto.components.settings.GrokAccountsSection.e5f6a7b8c9',
                  'Not signed in to Grok CLI'
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.GrokAccountsSection.f6a7b8c9d0',
                  'In a terminal, run grok login, then click Refresh usage here.'
                )}
              </p>
            </>
          )}
          {status?.error ? <p className="text-xs text-destructive">{status.error}</p> : null}
        </div>
        <Button
          variant="outline"
          size="xs"
          disabled={refreshing}
          onClick={() => void handleRefreshUsage()}
          className="shrink-0 gap-1"
        >
          {refreshing ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {t('auto.components.settings.GrokAccountsSection.3325d996cb', 'Refresh usage')}
        </Button>
      </div>

      {usageWindow ? (
        <SearchableSetting
          title={
            usageIsWeekly
              ? t('auto.components.settings.GrokAccountsSection.a8f3e2c1b4', 'Weekly credits')
              : t('auto.components.settings.GrokAccountsSection.e6dadc1e2b', 'Monthly usage')
          }
          description={
            usageIsWeekly
              ? t(
                  'auto.components.settings.GrokAccountsSection.b7e2d9f0a3',
                  'Same weekly credit % as the grok /usage screen in the terminal.'
                )
              : t(
                  'auto.components.settings.GrokAccountsSection.75e396bf42',
                  'Included monthly usage for Grok unified-billing accounts.'
                )
          }
          keywords={getAccountsGrokSearchEntries()[0]?.keywords}
          className="py-3"
        >
          <div className="flex items-center gap-2 text-xs">
            <Badge variant="secondary" className="tabular-nums">
              {formatBareUsagePercentage(usageWindow.usedPercent, display, t)}
            </Badge>
            {usageWindow.resetDescription ? (
              <span className="text-muted-foreground">
                {t('auto.components.settings.GrokAccountsSection.c6d1a8f4e2', 'Resets {{when}}', {
                  when: usageWindow.resetDescription
                })}
              </span>
            ) : null}
            {grokUsage?.status === 'error' ? (
              <span className="shrink-0 text-muted-foreground">
                <UsageUpdatedAge updatedAt={grokUsage.updatedAt} />
              </span>
            ) : null}
            {grokUsage?.usageMetadata?.authProvenance ? (
              <span className="truncate text-muted-foreground">
                {grokUsage.usageMetadata.authProvenance}
              </span>
            ) : null}
          </div>
        </SearchableSetting>
      ) : unavailableReason ? (
        <SearchableSetting
          title={t('auto.components.settings.GrokAccountsSection.0bb18642b7', 'Usage')}
          description={t(
            'auto.components.settings.GrokAccountsSection.a8f4139350',
            'Grok reported no usage percentage for this account.'
          )}
          keywords={getAccountsGrokSearchEntries()[0]?.keywords}
          className="py-3"
        >
          <p className="text-xs text-muted-foreground">{unavailableReason}</p>
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
