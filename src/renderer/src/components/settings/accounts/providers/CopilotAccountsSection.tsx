import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../../store/index'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import type {
  CopilotAccountStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { copilotUnconfirmedLabel } from '../../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { getDisplayedUsagePercentage } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../../search/settings-search'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ACCOUNTS_SECTION_IDS, getAccountsCopilotSearchEntries } from '../accounts-search'

async function refreshShownCopilotUsage(
  refreshRateLimits: () => Promise<unknown>,
  setRefreshing: (refreshing: boolean) => void
): Promise<void> {
  setRefreshing(true)
  try {
    await refreshRateLimits()
  } finally {
    setRefreshing(false)
  }
}

/** Accounts pane row. Hidden unless this owner shows Copilot and search matches. */
export function copilotAccountsPaneSection(
  searchQuery: string,
  shown: boolean
): React.JSX.Element | null {
  if (!shown || !matchesSettingsSearch(searchQuery, getAccountsCopilotSearchEntries())) {
    return null
  }
  return <CopilotAccountsSection key="copilot" />
}

const COPILOT_SETTINGS_URL = 'https://github.com/settings/copilot'
const SEARCH_KEYWORDS = ['copilot', 'usage', 'aic', 'credits', 'github', 'status bar']

export function CopilotAccountsSection({
  status: statusOverride,
  usage: usageOverride
}: {
  /** Skip the host sign-in read and show this account. Used to render two readings together. */
  status?: CopilotAccountStatus | null
  /** Skip the store reading and show this usage. Omit it to keep the live rate limits. */
  usage?: ProviderRateLimits | null
} = {}): React.JSX.Element {
  const t = useTranslate()
  const refreshRateLimits = useAppStore((s) => s.refreshRateLimits)
  const storedUsage = useAppStore((s) => s.rateLimits.copilot)
  const copilotUsage = usageOverride === undefined ? storedUsage : usageOverride
  const [loadedStatus, setStatus] = useState<CopilotAccountStatus | null>(null)
  const status = statusOverride === undefined ? loadedStatus : statusOverride
  const [loaded, setLoaded] = useState(statusOverride !== undefined)
  const loading = statusOverride === undefined ? !loaded : false
  const [refreshing, setRefreshing] = useState(false)
  const latestLoad = useRef(0)
  const surfaceOpen = useRef<Promise<number> | null>(null)

  const loadStatus = useCallback(async (): Promise<void> => {
    const generation = latestLoad.current + 1
    latestLoad.current = generation
    const apply = (next: CopilotAccountStatus): void => {
      if (latestLoad.current !== generation) {
        return
      }
      setStatus(next)
      setLoaded(true)
    }
    try {
      apply(await window.api.copilotAccounts.getStatus())
    } catch (error) {
      console.error('Failed to load Copilot account status:', error)
      apply({
        signedIn: false,
        login: null,
        planType: null,
        error: error instanceof Error ? error.message : 'Unable to read Copilot sign-in',
        configRead: 'read-error'
      })
    }
  }, [])

  useEffect(() => {
    if (statusOverride !== undefined) {
      return
    }
    void loadStatus()
  }, [loadStatus, statusOverride, storedUsage?.updatedAt])

  useEffect(() => {
    if (statusOverride !== undefined) {
      return
    }
    let releaseId: number | null = null
    let cancelled = false
    const opened = window.api.copilotAccounts.openSettingsSurface()
    surfaceOpen.current = opened
    void opened.then((id) => {
      if (cancelled) {
        void window.api.copilotAccounts.closeSettingsSurface(id)
        return
      }
      releaseId = id
    })
    return () => {
      cancelled = true
      surfaceOpen.current = null
      if (releaseId !== null) {
        const id = releaseId
        releaseId = null
        void window.api.copilotAccounts.closeSettingsSurface(id)
      }
    }
  }, [statusOverride])

  const handleRefreshUsage = async (): Promise<void> => {
    if (surfaceOpen.current) {
      await surfaceOpen.current.catch(() => undefined)
    }
    try {
      await refreshShownCopilotUsage(refreshRateLimits, setRefreshing)
    } finally {
      if (statusOverride === undefined) {
        await loadStatus()
      }
    }
  }

  const signedIn = status?.signedIn === true
  const unconfirmed = status?.configRead === 'unconfirmed'
  const buckets = copilotUsage?.buckets ?? []
  const aic = buckets.find((bucket) => bucket.name === COPILOT_AIC_BUCKET_NAME) ?? null
  const detailBuckets = buckets.filter((bucket) => bucket.name !== COPILOT_AIC_BUCKET_NAME)
  const displayedLogin = status?.login ?? null
  const usageLogin = copilotUsage?.usageMetadata?.copilotLogin
  const creditsMatchDisplayedLogin =
    displayedLogin != null && usageLogin != null && usageLogin === displayedLogin
  const usageLoginUnconfirmed = displayedLogin == null || usageLogin == null
  const usageAttributionNotice = creditsMatchDisplayedLogin
    ? null
    : usageLoginUnconfirmed
      ? t(
          'auto.components.settings.CopilotAccountsSection.usageDescriptionUnconfirmedLogin',
          'The status bar shows how much of this AIC allowance is left. The sign-in for this reading is not confirmed. Chat and completions stay in the usage details.'
        )
      : t(
          'auto.components.settings.CopilotAccountsSection.usageDescriptionUnmatchedLogin',
          'These credits are not from the Copilot CLI login shown here. Chat and completions stay in the usage details.'
        )

  return (
    <div id={ACCOUNTS_SECTION_IDS.copilot} className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="copilot" size={16} />
            {t('auto.components.settings.CopilotAccountsSection.title', 'Copilot')}
          </span>
        }
        description={t(
          'auto.components.settings.CopilotAccountsSection.subtitle',
          'Orca does not read Copilot CLI credentials.'
        )}
        action={
          <a
            href={COPILOT_SETTINGS_URL}
            target="_blank"
            onClick={openAppHttpLinkFromAnchor}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('auto.components.settings.CopilotAccountsSection.dashboardLink', 'GitHub Copilot')}
            <ExternalLink className="size-3" />
          </a>
        }
      >
        <div className="flex items-start gap-3 py-3">
          <ShieldCheck
            className={cn(
              'mt-0.5 size-4 shrink-0',
              signedIn ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
          <div className="min-w-0 flex-1 space-y-1">
            {loading ? (
              <p className="text-xs text-muted-foreground">
                {t('auto.components.settings.CopilotAccountsSection.loading', 'Loading…')}
              </p>
            ) : unconfirmed ? (
              <p className="text-xs font-medium">{copilotUnconfirmedLabel(t)}</p>
            ) : signedIn ? (
              <>
                <p className="truncate text-xs font-medium">
                  {status?.login ??
                    t('auto.components.settings.CopilotAccountsSection.signedIn', 'Signed in')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {status?.planType
                    ? creditsMatchDisplayedLogin
                      ? t(
                          'auto.components.settings.CopilotAccountsSection.signedInPlan',
                          'Signed in with Copilot CLI ({{plan}}). The status bar shows this account’s AI credits.',
                          { plan: status.planType }
                        )
                      : t(
                          'auto.components.settings.CopilotAccountsSection.signedInPlanOnly',
                          'Signed in with Copilot CLI ({{plan}}).',
                          { plan: status.planType }
                        )
                    : creditsMatchDisplayedLogin
                      ? t(
                          'auto.components.settings.CopilotAccountsSection.signedInGeneric',
                          'Signed in with Copilot CLI. The status bar shows this account’s AI credits.'
                        )
                      : t(
                          'auto.components.settings.CopilotAccountsSection.signedInGenericOnly',
                          'Signed in with Copilot CLI.'
                        )}
                </p>
              </>
            ) : status?.error ? (
              <p className="text-xs font-medium">{status.error}</p>
            ) : (
              <>
                <p className="text-xs font-medium">
                  {t(
                    'auto.components.settings.CopilotAccountsSection.signedOut',
                    'No Copilot CLI sign-in found on this computer'
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.CopilotAccountsSection.signedOutHelp',
                    'Run copilot login in a terminal, then click Refresh usage.'
                  )}
                </p>
              </>
            )}
            {signedIn && status?.error ? (
              <p className="text-xs text-destructive">{status.error}</p>
            ) : null}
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

        {signedIn && !unconfirmed && aic ? (
          <SearchableSetting
            title={t('auto.components.settings.CopilotAccountsSection.usageTitle', 'AI credits')}
            description={
              usageAttributionNotice ??
              t(
                'auto.components.settings.CopilotAccountsSection.usageDescription',
                'The status bar shows how much of this AIC allowance is left. Chat and completions stay in the usage details.'
              )
            }
            keywords={SEARCH_KEYWORDS}
            className="py-3"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs">
                <Badge variant="secondary">
                  <span className="tabular-nums">
                    {getDisplayedUsagePercentage(aic.usedPercent, 'remaining')}%
                  </span>
                </Badge>
                <span className="text-muted-foreground">
                  {t('auto.components.settings.CopilotAccountsSection.aicRemaining', 'AIC left')}
                </span>
                {usageAttributionNotice ? (
                  <span className="text-muted-foreground">{usageAttributionNotice}</span>
                ) : null}
              </div>
              {detailBuckets.map((bucket) => (
                <div key={bucket.name} className="flex items-center gap-2 text-xs">
                  <Badge variant="secondary">
                    <span className="tabular-nums">
                      {getDisplayedUsagePercentage(bucket.usedPercent, 'remaining')}%
                    </span>
                  </Badge>
                  <span className="text-muted-foreground">{bucket.name}</span>
                </div>
              ))}
              {aic.resetDescription ? (
                <p className="text-xs text-muted-foreground">
                  {t('auto.components.settings.CopilotAccountsSection.resets', 'Resets {{when}}', {
                    when: aic.resetDescription
                  })}
                </p>
              ) : null}
            </div>
          </SearchableSetting>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
