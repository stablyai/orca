import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import type { CopilotAccountStatus } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  COPILOT_AIC_BUCKET_NAME,
  COPILOT_CHAT_BUCKET_NAME,
  COPILOT_COMPLETIONS_BUCKET_NAME
} from '../../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { clampUsedPercent } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { AccountProvider } from '../account-provider'
import { useCurrentUsage } from '../../../status-bar/usage/useCurrentUsage'
import { LastResetUsage } from '../usage/account-usage-limits'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import { appStoreActions } from '@/store/actions'
import { CopilotCachedUsageNote } from './CopilotCachedUsageNote'

const COPILOT_SETTINGS_URL = 'https://github.com/settings/copilot'
const SEARCH_KEYWORDS = ['copilot', 'github', 'aic', 'ai credits', 'usage', 'rate limit']

function secondaryBucketLabel(name: string, t: Translate): string {
  if (name === COPILOT_CHAT_BUCKET_NAME) {
    return t('auto.components.settings.CopilotAccountsSection.bucketChat', 'Chat')
  }
  if (name === COPILOT_COMPLETIONS_BUCKET_NAME) {
    return t('auto.components.settings.CopilotAccountsSection.bucketCompletions', 'Completions')
  }
  return name
}

function sourceLabel(
  source: CopilotAccountStatus['source'],
  t: Translate = translate
): string | null {
  if (source === 'gh-cli') {
    return t('auto.components.settings.CopilotAccountsSection.source.ghCli', 'GitHub CLI')
  }
  if (source === 'cli-cache') {
    return t('auto.components.settings.CopilotAccountsSection.source.cliCache', 'Copilot CLI cache')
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

async function runCopilotRefresh(
  refresh: () => Promise<void>,
  setRefreshing: (value: boolean) => void
): Promise<void> {
  setRefreshing(true)
  try {
    await refresh()
  } finally {
    setRefreshing(false)
  }
}

export function CopilotAccountsSection(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const refreshCopilotRateLimits = appStoreActions.refreshCopilotRateLimits
  const copilotUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.copilot)
  const currentUsage = useCurrentUsage(copilotUsage)
  const [status, setStatus] = useState<CopilotAccountStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const latestLoad = useRef(0)

  const loadStatus = useCallback(async (): Promise<void> => {
    const generation = latestLoad.current + 1
    latestLoad.current = generation
    const apply = (next: CopilotAccountStatus): void => {
      if (latestLoad.current !== generation) {
        return
      }
      setStatus(next)
      setLoading(false)
    }
    try {
      apply(await window.api.copilotAccounts.getStatus())
    } catch (error) {
      console.error('Failed to load Copilot account status:', error)
      apply({
        signedIn: false,
        login: null,
        host: null,
        planType: null,
        source: null,
        mismatchLogin: null,
        error:
          error instanceof Error
            ? error.message
            : translate(
                'auto.components.settings.CopilotAccountsSection.statusLoadFailed',
                'Unable to read Copilot CLI sign-in'
              )
      })
    }
  }, [])

  // A CLI-cache reading keeps the same updatedAt across refreshes, so its reason also signals a new one.
  useEffect(() => {
    void loadStatus()
  }, [loadStatus, copilotUsage?.updatedAt, copilotUsage?.error])

  const handleRefreshUsage = (): void => {
    void runCopilotRefresh(refreshCopilotRateLimits, setRefreshing)
  }

  const signedIn = status?.signedIn === true
  const buckets = currentUsage.limits?.buckets ?? []
  const lastReset = buckets.length === 0 ? currentUsage.lastReset : null
  const aicBucket = buckets.find((bucket) => bucket.name === COPILOT_AIC_BUCKET_NAME) ?? null
  const secondaryBuckets = buckets.filter((bucket) => bucket.name !== COPILOT_AIC_BUCKET_NAME)
  const planType = status?.planType ?? copilotUsage?.planType ?? null
  const effectiveSource: CopilotAccountStatus['source'] =
    copilotUsage?.usageMetadata?.credentialSource === 'gh-cli'
      ? 'gh-cli'
      : copilotUsage?.usageMetadata?.credentialSource === 'cli-cache'
        ? 'cli-cache'
        : (status?.source ?? null)
  const readingSource = sourceLabel(effectiveSource, t)
  const resetDate = formatResetDate(aicBucket?.resetsAt ?? buckets[0]?.resetsAt ?? null, intlLocale)
  const unavailableReason =
    signedIn && buckets.length === 0
      ? copilotUsage?.status === 'unavailable' || copilotUsage?.status === 'error'
        ? (copilotUsage.error ?? null)
        : null
      : null
  const ghMismatchLogin = effectiveSource === 'cli-cache' ? (status?.mismatchLogin ?? null) : null
  // The mismatch line already explains a reading that waits on `gh` setup.
  const showCachedUsageNote =
    signedIn && !(ghMismatchLogin && copilotUsage?.usageMetadata?.refreshNeedsGhSetup)

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.copilot}
      usageOnly
      name="GitHub Copilot"
      limits={copilotUsage}
      currentUsage={currentUsage}
      configured={signedIn}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="copilot" size={16} />
          {t('auto.components.settings.CopilotAccountsSection.title', 'GitHub Copilot')}
        </span>
      }
      description={t(
        'auto.components.settings.CopilotAccountsSection.subtitle',
        'Read credits from your local Copilot CLI login. Orca never uses or stores your GitHub token.'
      )}
      action={
        <a
          href={COPILOT_SETTINGS_URL}
          target="_blank"
          onClick={openAppHttpLinkFromAnchor}
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('auto.components.settings.CopilotAccountsSection.settingsLink', 'Copilot settings')}
          <ExternalLink className="size-3" />
        </a>
      }
    >
      <div className="flex flex-wrap items-start gap-3 py-3">
        <ShieldCheck
          className={cn(
            'mt-0.5 size-4 shrink-0',
            signedIn && copilotUsage?.buckets?.length ? 'text-foreground' : 'text-muted-foreground'
          )}
        />
        <div className="min-w-0 grow basis-44 space-y-1">
          {loading ? (
            <p className="text-xs text-muted-foreground">
              {t('auto.components.settings.CopilotAccountsSection.loading', 'Loading…')}
            </p>
          ) : signedIn ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="truncate text-xs font-medium">
                  {status?.login
                    ? `@${status.login}`
                    : t('auto.components.settings.CopilotAccountsSection.signedIn', 'Signed in')}
                </p>
                {planType ? <Badge variant="secondary">{planType}</Badge> : null}
                {status?.host && status.host !== 'github.com' ? (
                  <span className="text-xs text-muted-foreground">{status.host}</span>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {readingSource
                  ? t(
                      'auto.components.settings.CopilotAccountsSection.signedInFrom',
                      'Signed in. Orca reads AI credits from {{source}}.',
                      { source: readingSource }
                    )
                  : t(
                      'auto.components.settings.CopilotAccountsSection.signedInGeneric',
                      'Signed in via Copilot CLI on this computer.'
                    )}
              </p>
              {ghMismatchLogin ? (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.CopilotAccountsSection.ghMismatch',
                    'GitHub CLI is signed in as @{{ghLogin}}; using Copilot CLI cache for @{{copilotLogin}}.',
                    { ghLogin: ghMismatchLogin, copilotLogin: status?.login ?? '' }
                  )}
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p className="text-xs font-medium">
                {t(
                  'auto.components.settings.CopilotAccountsSection.signedOut',
                  'No GitHub Copilot CLI sign-in found on this computer'
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.CopilotAccountsSection.signedOutHelp',
                  'Run copilot login in a terminal, then click Refresh usage here.'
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
          {t('auto.components.settings.CopilotAccountsSection.refreshUsage', 'Refresh usage')}
        </Button>
      </div>

      {buckets.length > 0 || lastReset ? (
        <SearchableSetting
          title={t('auto.components.settings.CopilotAccountsSection.usageTitle', 'AI credits')}
          description={t(
            'auto.components.settings.CopilotAccountsSection.usageDescription',
            'The status bar shows your remaining AI credits. Chat and Completions appear in usage details.'
          )}
          keywords={SEARCH_KEYWORDS}
          className="py-3"
        >
          <div className="space-y-1.5">
            {lastReset ? (
              <LastResetUsage
                label={
                  lastReset.label === COPILOT_AIC_BUCKET_NAME
                    ? t('auto.components.settings.CopilotAccountsSection.usageTitle', 'AI credits')
                    : secondaryBucketLabel(lastReset.label, t)
                }
                window={lastReset.window}
                now={currentUsage.now}
              />
            ) : null}
            {aicBucket ? (
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {Math.round(100 - clampUsedPercent(aicBucket.usedPercent))}%
                  </span>
                </Badge>
                <span className="text-muted-foreground">
                  {t(
                    'auto.components.settings.CopilotAccountsSection.aicRemaining',
                    'AI credits remaining'
                  )}
                </span>
              </div>
            ) : null}
            {secondaryBuckets.map((bucket) => (
              <div key={bucket.name} className="flex items-center gap-2 text-xs">
                <Badge variant="outline">
                  <span className="tabular-nums">
                    {Math.round(100 - clampUsedPercent(bucket.usedPercent))}%
                  </span>
                </Badge>
                <span className="text-muted-foreground">
                  {secondaryBucketLabel(bucket.name, t)}
                </span>
              </div>
            ))}
            {resetDate ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.CopilotAccountsSection.resets', 'Resets {{when}}', {
                  when: resetDate
                })}
              </p>
            ) : null}
            {copilotUsage && showCachedUsageNote ? (
              <CopilotCachedUsageNote usage={copilotUsage} />
            ) : null}
          </div>
        </SearchableSetting>
      ) : unavailableReason ? (
        <SearchableSetting
          title={t('auto.components.settings.CopilotAccountsSection.usageLabel', 'Usage')}
          description={t(
            'auto.components.settings.CopilotAccountsSection.noAllowance',
            'Copilot reported no AI credit allowance for this account.'
          )}
          keywords={SEARCH_KEYWORDS}
          className="py-3"
        >
          <p className="text-xs text-muted-foreground">{unavailableReason}</p>
        </SearchableSetting>
      ) : null}
    </AccountProvider>
  )
}
