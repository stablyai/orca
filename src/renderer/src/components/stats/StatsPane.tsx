import { useCallback, useEffect, useState } from 'react'
import { BarChart3, Bot, Check, ChevronDown, Clock, Coins, GitPullRequest } from 'lucide-react'
import { normalizeCustomModelPricingEntries } from '#shared/agent-usage/pricing/custom-model-pricing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ModelPricingDialog, type ModelPricingDraftRequest } from './ModelPricingDialog'
import { Badge } from '../ui/badge'
import { StatCard } from './StatCard'
import { ClaudeUsagePane } from './ClaudeUsagePane'
import { CodexUsagePane } from './CodexUsagePane'
import { GrokUsagePane } from './GrokUsagePane'
import { OpenCodeUsagePane } from './OpenCodeUsagePane'
import { MuseUsagePane } from './MuseUsagePane'
import { UsageOverviewPane } from './UsageOverviewPane'
import {
  StatsHostCaption,
  StatsHostScope,
  StatsHostTooOldNotice,
  type StatsHost
} from './StatsHostScope'
import { usageHostKey } from '../../store/slices/usage/usage-host'
import type { StatsHostUsageSupport } from '../../store/slices/process-stats/stats'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
export { getStatsPaneSearchEntries } from './stats-search'

function formatDuration(ms: number, intlLocale: string): string {
  const narrow = (value: number, unit: 'day' | 'hour' | 'minute'): string =>
    formatUiNarrowDuration(value, unit, intlLocale)
  if (ms <= 0) {
    return narrow(0, 'minute')
  }

  const totalMinutes = Math.floor(ms / 60_000)
  const totalHours = Math.floor(totalMinutes / 60)
  const totalDays = Math.floor(totalHours / 24)
  const remainingHours = totalHours % 24
  const remainingMinutes = totalMinutes % 60

  if (totalDays > 0) {
    return `${narrow(totalDays, 'day')} ${narrow(remainingHours, 'hour')}`
  }
  if (totalHours > 0) {
    return `${narrow(totalHours, 'hour')} ${narrow(remainingMinutes, 'minute')}`
  }
  return narrow(totalMinutes, 'minute')
}

function formatTrackingSince(
  timestamp: number | null,
  t: Translate = translate,
  intlLocale: string = getIntlLocale()
): string {
  if (!timestamp) {
    return ''
  }
  const date = new Date(timestamp)
  return t('auto.components.stats.StatsPane.trackingSince', 'Tracking since {{value0}}', {
    value0: date.toLocaleDateString(intlLocale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    })
  })
}

type UsageTab = 'overview' | 'claude' | 'codex' | 'opencode' | 'muse' | 'grok'

const USAGE_ANALYTICS_OPTIONS = [
  {
    id: 'overview',
    get label() {
      return translate('auto.components.stats.StatsPane.b2cf4310ce', 'Overview')
    }
  },
  {
    id: 'claude',
    get label() {
      return translate('auto.components.stats.StatsPane.85457c02fe', 'Claude')
    }
  },
  {
    id: 'codex',
    get label() {
      return translate('auto.components.stats.StatsPane.7d26110cea', 'Codex')
    }
  },
  {
    id: 'opencode',
    get label() {
      return translate('auto.components.stats.StatsPane.1e696db2f6', 'OpenCode')
    }
  },
  {
    id: 'muse',
    get label() {
      return translate('auto.lib.agent.catalog.muse_label', 'Muse')
    }
  },
  {
    id: 'grok',
    get label() {
      return translate('auto.components.stats.StatsPane.grokUsageTab', 'Grok')
    }
  }
] as const satisfies readonly { id: UsageTab; label: string }[]

function UsageAnalyticsOptionIcon({ tab }: { tab: UsageTab }): React.JSX.Element {
  if (tab === 'overview') {
    return <BarChart3 className="size-3.5 text-muted-foreground" />
  }
  return <AgentIcon agent={tab} size={14} />
}

const LOCAL_STATS_HOST: StatsHost = { target: { kind: 'local' }, name: null }

/** Stats & Usage for the host picked in Settings; this computer when none is. */
export function StatsPane({ host = LOCAL_STATS_HOST }: { host?: StatsHost }): React.JSX.Element {
  return (
    <StatsHostScope host={host}>
      {(usageSupport, view) => (
        <StatsPaneContent
          key={usageHostKey(host.target)}
          hostName={host.name}
          usageSupport={usageSupport}
          view={view}
        />
      )}
    </StatsHostScope>
  )
}

function StatsPaneContent({
  hostName,
  usageSupport,
  view
}: {
  hostName: string | null
  usageSupport: StatsHostUsageSupport
  /** The store's view of this host; a new one (contact returned) reads it again. */
  view: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const summary = useAppStoreKey('statsSummary')
  const customPricingCount = useAppStoreKey(
    'settings',
    (settings) => normalizeCustomModelPricingEntries(settings?.customModelPricing).length
  )
  const fetchStatsSummary = appStoreActions.fetchStatsSummary
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [activeUsageTab, setActiveUsageTab] = useState<UsageTab>('overview')
  const [pricingDialogOpen, setPricingDialogOpen] = useState(false)
  const [pricingDraft, setPricingDraft] = useState<ModelPricingDraftRequest | null>(null)

  const handleOpenPricingEditor = useCallback((draft: ModelPricingDraftRequest | null = null) => {
    setPricingDraft(draft)
    setPricingDialogOpen(true)
  }, [])
  // Grok credits come from this computer's status bar, so a remote host has no Grok tab.
  const usageOptions = hostName
    ? USAGE_ANALYTICS_OPTIONS.filter((option) => option.id !== 'grok')
    : USAGE_ANALYTICS_OPTIONS
  const activeUsageOption =
    usageOptions.find((option) => option.id === activeUsageTab) ?? usageOptions[0]

  useEffect(() => {
    recordFeatureInteraction('usage-tracking')
  }, [recordFeatureInteraction])

  useEffect(() => {
    void fetchStatsSummary()
  }, [view, fetchStatsSummary])

  return (
    <div className="space-y-5">
      {hostName ? <StatsHostCaption name={hostName} /> : null}
      {summary ? (
        <div className="space-y-3">
          {summary.totalAgentsSpawned === 0 && summary.totalPRsCreated === 0 ? (
            <div className="flex min-h-[8rem] items-center justify-center rounded-lg border border-dashed border-border/60 bg-card/30 text-sm text-muted-foreground">
              {t(
                'auto.components.stats.StatsPane.73ed07859c',
                'Start your first agent to begin tracking'
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3">
                <StatCard
                  label={t('auto.components.stats.StatsPane.9dbec9e675', 'Agents spawned')}
                  value={summary.totalAgentsSpawned.toLocaleString(intlLocale)}
                  icon={<Bot className="size-4" />}
                />
                <StatCard
                  label={t('auto.components.stats.StatsPane.1c96f433e2', 'Time agents worked')}
                  value={formatDuration(summary.totalAgentTimeMs, intlLocale)}
                  icon={<Clock className="size-4" />}
                />
                <StatCard
                  label={t('auto.components.stats.StatsPane.a58aba506f', 'PRs created')}
                  value={summary.totalPRsCreated.toLocaleString(intlLocale)}
                  icon={<GitPullRequest className="size-4" />}
                />
              </div>
              {formatTrackingSince(summary.firstEventAt, t, intlLocale) && (
                <p className="px-1 text-xs text-muted-foreground">
                  {formatTrackingSince(summary.firstEventAt, t, intlLocale)}
                </p>
              )}
            </>
          )}
        </div>
      ) : null}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {t('auto.components.stats.StatsPane.c79f073d4c', 'Usage Analytics')}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="custom-model-pricing-button"
              onClick={() => handleOpenPricingEditor(null)}
            >
              <Coins className="size-3.5 text-muted-foreground" aria-hidden />
              <span>{t('stats.modelPricing.triggerButton', 'Model pricing')}</span>
              {customPricingCount > 0 ? (
                <Badge variant="secondary" className="ml-0.5 h-4 px-1.5 text-3xs">
                  {customPricingCount}
                </Badge>
              ) : null}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="usage-provider-select"
                  aria-label={t(
                    'auto.components.stats.StatsPane.42d3e0bdf7',
                    'Usage analytics provider: {{value0}}',
                    { value0: activeUsageOption.label }
                  )}
                  className="min-w-36 justify-between"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <UsageAnalyticsOptionIcon tab={activeUsageOption.id} />
                    <span className="truncate">{activeUsageOption.label}</span>
                  </span>
                  <ChevronDown className="ml-1 size-3.5 text-muted-foreground" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {usageOptions.map((option) => (
                  <DropdownMenuItem key={option.id} onSelect={() => setActiveUsageTab(option.id)}>
                    <span className="flex min-w-0 items-center gap-2">
                      <UsageAnalyticsOptionIcon tab={option.id} />
                      <span className="truncate">{option.label}</span>
                    </span>
                    <Check
                      className={`ml-auto size-3.5 ${
                        activeUsageTab === option.id ? 'opacity-100' : 'opacity-0'
                      }`}
                      aria-hidden
                    />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Mount only the active panel to avoid hidden layout/focus churn jittering the scroll-tracked settings page. */}
        <div key={view}>
          {usageSupport === 'checking' ? (
            // Panes would start reads before the host says whether it can answer them.
            <ClaudeUsageLoadingState title={activeUsageOption.label} />
          ) : usageSupport === 'unsupported' && hostName ? (
            <StatsHostTooOldNotice name={hostName} />
          ) : activeUsageTab === 'overview' ? (
            <UsageOverviewPane />
          ) : activeUsageTab === 'claude' ? (
            <ClaudeUsagePane onConfigureModelPricing={handleOpenPricingEditor} />
          ) : activeUsageTab === 'codex' ? (
            <CodexUsagePane onConfigureModelPricing={handleOpenPricingEditor} />
          ) : activeUsageTab === 'opencode' ? (
            <OpenCodeUsagePane onConfigureModelPricing={handleOpenPricingEditor} />
          ) : activeUsageTab === 'muse' ? (
            <MuseUsagePane onConfigureModelPricing={handleOpenPricingEditor} />
          ) : (
            <GrokUsagePane />
          )}
        </div>
      </div>

      <ModelPricingDialog
        open={pricingDialogOpen}
        onOpenChange={(nextOpen) => {
          setPricingDialogOpen(nextOpen)
          if (!nextOpen) {
            setPricingDraft(null)
          }
        }}
        initialDraft={pricingDraft}
      />
    </div>
  )
}
