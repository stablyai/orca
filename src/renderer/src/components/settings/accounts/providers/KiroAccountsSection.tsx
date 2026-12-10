import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '../../../../store/index'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import type { KiroAccountStatus } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { clampUsedPercent } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatCreditCount } from '../../../../../../shared/agent-usage/display/credit-count-format'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'

const KIRO_SETTINGS_URL = 'https://kiro.dev/pricing/'
const SEARCH_KEYWORDS = ['kiro', 'credits', 'usage', 'rate limit', 'aws']

function sourceLabel(
  source: KiroAccountStatus['credentialSource'],
  t: Translate = translate
): string | null {
  if (source === 'kiro-cli') {
    return t('auto.components.settings.KiroAccountsSection.source.cli', 'Kiro CLI')
  }
  if (source === 'kiro-ide') {
    return t('auto.components.settings.KiroAccountsSection.source.ide', 'Kiro IDE')
  }
  return null
}

function formatResetDate(resetsAt: number | null, locale: string): string | null {
  if (!resetsAt) {
    return null
  }
  try {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
      new Date(resetsAt)
    )
  } catch {
    return null
  }
}

async function runKiroRefresh(
  refresh: () => Promise<void>,
  loadStatus: () => Promise<void>,
  setRefreshing: (value: boolean) => void
): Promise<void> {
  setRefreshing(true)
  try {
    await refresh()
  } finally {
    await loadStatus()
    setRefreshing(false)
  }
}

export function KiroAccountsSection(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const refreshKiroRateLimits = useAppStore((s) => s.refreshKiroRateLimits)
  const kiroUsage = useAppStore((s) => s.rateLimits.kiro)
  const [status, setStatus] = useState<KiroAccountStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const latestLoad = useRef(0)

  const loadStatus = useCallback(async (): Promise<void> => {
    const generation = latestLoad.current + 1
    latestLoad.current = generation
    const apply = (next: KiroAccountStatus): void => {
      if (latestLoad.current !== generation) {
        return
      }
      setStatus(next)
      setLoading(false)
    }
    try {
      apply(await window.api.kiroAccounts.getStatus())
    } catch (error) {
      console.error('Failed to load Kiro account status:', error)
      apply({
        signedIn: false,
        planType: null,
        region: null,
        credentialSource: null,
        tokenFresh: false,
        error:
          error instanceof Error
            ? error.message
            : translate(
                'auto.components.settings.KiroAccountsSection.statusLoadFailed',
                'Unable to read Kiro sign-in'
              )
      })
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus, kiroUsage?.updatedAt])

  const handleRefreshUsage = (): void => {
    void runKiroRefresh(refreshKiroRateLimits, loadStatus, setRefreshing)
  }

  const signedIn = status?.signedIn === true
  const monthly = kiroUsage?.monthly ?? null
  const buckets = kiroUsage?.buckets ?? []
  const extraUsage = kiroUsage?.extraUsage ?? null
  const hasReadings = monthly !== null || buckets.length > 0 || extraUsage !== null
  const planType = status?.planType ?? kiroUsage?.planType ?? null
  const effectiveSource: KiroAccountStatus['credentialSource'] =
    kiroUsage?.usageMetadata?.credentialSource === 'kiro-cli'
      ? 'kiro-cli'
      : kiroUsage?.usageMetadata?.credentialSource === 'kiro-ide'
        ? 'kiro-ide'
        : (status?.credentialSource ?? null)
  const readingSource = sourceLabel(effectiveSource, t)
  const resetDate = formatResetDate(monthly?.resetsAt ?? buckets[0]?.resetsAt ?? null, intlLocale)
  const unavailableReason =
    signedIn && !hasReadings
      ? kiroUsage?.status === 'unavailable' || kiroUsage?.status === 'error'
        ? (kiroUsage.error ?? null)
        : null
      : null
  const staleUsageError =
    kiroUsage?.status === 'error' && hasReadings ? (kiroUsage.error ?? null) : null
  const monthlyRemainingCredits =
    monthly?.unit === 'credits' &&
    typeof monthly.usedAmount === 'number' &&
    typeof monthly.limitAmount === 'number' &&
    monthly.limitAmount > 0
      ? Math.max(0, monthly.limitAmount - monthly.usedAmount)
      : null

  return (
    <div id={ACCOUNTS_SECTION_IDS.kiro} className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="kiro" size={16} />
            {t('auto.components.settings.KiroAccountsSection.title', 'Kiro')}
          </span>
        }
        description={t(
          'auto.components.settings.KiroAccountsSection.subtitle',
          'Shows monthly credit usage for your Kiro CLI or Kiro IDE sign-in on this computer. Orca reads your login read-only and never refreshes tokens.'
        )}
        action={
          <a
            href={KIRO_SETTINGS_URL}
            target="_blank"
            onClick={openAppHttpLinkFromAnchor}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.KiroAccountsSection.plansLink', 'Kiro plans')}
            <ExternalLink className="size-3" />
          </a>
        }
      >
        <div className="flex items-start gap-3 py-3">
          <ShieldCheck
            className={cn(
              'mt-0.5 size-4 shrink-0',
              signedIn && hasReadings ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
          <div className="min-w-0 flex-1 space-y-1">
            {loading ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.KiroAccountsSection.loading', 'Loading…')}
              </p>
            ) : signedIn ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="truncate text-xs font-medium">
                    {t('auto.components.settings.KiroAccountsSection.signedIn', 'Signed in')}
                  </p>
                  {planType ? <Badge variant="secondary">{planType}</Badge> : null}
                  {status?.region ? (
                    <span className="text-xs text-muted-foreground">{status.region}</span>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {readingSource
                    ? t(
                        'auto.components.settings.KiroAccountsSection.signedInFrom',
                        'Signed in. Orca reads monthly credits from {{source}}.',
                        { source: readingSource }
                      )
                    : t(
                        'auto.components.settings.KiroAccountsSection.signedInGeneric',
                        'Signed in via Kiro on this computer.'
                      )}
                </p>
              </>
            ) : status?.error ? (
              <p className="text-xs font-medium">
                {t(
                  'auto.components.settings.KiroAccountsSection.statusReadErrorTitle',
                  'Unable to verify Kiro sign-in'
                )}
              </p>
            ) : (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.KiroAccountsSection.signedOut',
                    'No Kiro sign-in found on this computer'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.KiroAccountsSection.signedOutHelp',
                    'Run kiro-cli login in a terminal (or sign in to Kiro IDE), then click Refresh usage here.'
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
            className="shrink-0"
          >
            {refreshing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.settings.KiroAccountsSection.refreshUsage', 'Refresh usage')}
          </Button>
        </div>

        {hasReadings ? (
          <SearchableSetting
            title={t('auto.components.settings.KiroAccountsSection.usageTitle', 'Monthly credits')}
            description={t(
              'auto.components.settings.KiroAccountsSection.usageDescription',
              'The status bar shows your monthly Kiro credit allowance and next reset date.'
            )}
            keywords={SEARCH_KEYWORDS}
            className="py-3"
          >
            <div className="space-y-1.5">
              {monthly ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="secondary">
                    <span className="tabular-nums">
                      {Math.round(clampUsedPercent(monthly.usedPercent))}%
                    </span>
                  </Badge>
                  <span className="text-muted-foreground">
                    {monthlyRemainingCredits !== null
                      ? t(
                          'auto.components.settings.KiroAccountsSection.monthlyCreditsRemaining',
                          '{{remaining}} / {{limit}} credits left',
                          {
                            remaining: formatCreditCount(monthlyRemainingCredits),
                            limit: formatCreditCount(monthly.limitAmount ?? 0)
                          }
                        )
                      : t(
                          'auto.components.settings.KiroAccountsSection.monthlyUsed',
                          'Monthly credits used'
                        )}
                  </span>
                </div>
              ) : null}
              {buckets.map((bucket) => (
                <div key={bucket.name} className="flex items-center gap-2 text-xs">
                  <Badge variant="outline">
                    <span className="tabular-nums">
                      {Math.round(clampUsedPercent(bucket.usedPercent))}%
                    </span>
                  </Badge>
                  <span className="text-muted-foreground">{bucket.name}</span>
                </div>
              ))}
              {extraUsage?.unit === 'credits' ? (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.KiroAccountsSection.overageAvailable',
                    '{{value0}} overage credits remaining',
                    { value0: formatCreditCount(extraUsage.balance) }
                  )}
                </p>
              ) : null}
              {resetDate ? (
                <p className="text-xs text-muted-foreground">
                  {t('auto.components.settings.KiroAccountsSection.resets', 'Resets {{when}}', {
                    when: resetDate
                  })}
                </p>
              ) : null}
              {staleUsageError ? (
                <p className="text-xs text-destructive">
                  {t(
                    'auto.components.settings.KiroAccountsSection.staleUsage',
                    'Last known usage — the latest refresh failed: {{reason}}',
                    { reason: staleUsageError }
                  )}
                </p>
              ) : null}
            </div>
          </SearchableSetting>
        ) : unavailableReason ? (
          <SearchableSetting
            title={t('auto.components.settings.KiroAccountsSection.usageLabel', 'Usage')}
            description={t(
              'auto.components.settings.KiroAccountsSection.noAllowance',
              'Kiro reported no credit allowance for this account.'
            )}
            keywords={SEARCH_KEYWORDS}
            className="py-3"
          >
            <p className="text-xs text-muted-foreground">{unavailableReason}</p>
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
