import { useEffect, useState } from 'react'
import { BarChart3, Bot, Check, ChevronDown, Clock, GitPullRequest } from 'lucide-react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { StatCard } from './StatCard'
import { ClaudeUsagePane } from './ClaudeUsagePane'
import { CodexUsagePane } from './CodexUsagePane'
import { GrokUsagePane } from './GrokUsagePane'
import { OpenCodeUsagePane } from './OpenCodeUsagePane'
import { MuseUsagePane } from './MuseUsagePane'
import { OllamaUsagePane } from './OllamaUsagePane'
import { OllamaIcon } from '../status-bar/accounts/provider-icons'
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
import { UsageOverviewLoadingState } from './usage-overview-sections'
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

type UsageTab = 'overview' | 'claude' | 'codex' | 'opencode' | 'muse' | 'grok' | 'ollama'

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
  },
  {
    id: 'ollama',
    get label() {
      return translate('auto.components.stats.StatsPane.ollamaUsageTab', 'Ollama')
    }
  }
] as const satisfies readonly { id: UsageTab; label: string }[]

function UsageAnalyticsOptionIcon({ tab }: { tab: UsageTab }): React.JSX.Element {
  if (tab === 'overview') {
    return <BarChart3 className="size-3.5 text-muted-foreground" />
  }
  // 'ollama' is a cloud subscription (no TUI binary), not a TuiAgent; use its own glyph.
  if (tab === 'ollama') {
    return <OllamaIcon size={14} />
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
          isRemoteHost={host.target.kind !== 'local'}
          usageSupport={usageSupport}
          view={view}
        />
      )}
    </StatsHostScope>
  )
}

function StatsPaneContent({
  hostName,
  isRemoteHost,
  usageSupport,
  view
}: {
  hostName: string | null
  isRemoteHost: boolean
  usageSupport: StatsHostUsageSupport
  /** The store's view of this host; a new one (contact returned) reads it again. */
  view: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const summary = useAppStoreKey('statsSummary')
  const fetchStatsSummary = appStoreActions.fetchStatsSummary
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [activeUsageTab, setActiveUsageTab] = useState<UsageTab>('overview')
  // Grok credits come from this computer's status bar, so a remote host has no Grok tab.
  const usageOptions = isRemoteHost
    ? USAGE_ANALYTICS_OPTIONS.filter((option) => option.id !== 'grok' && option.id !== 'ollama')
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
      ) : (
        <div className="space-y-3" aria-busy="true">
          <div className="grid grid-cols-3 gap-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="flex items-center gap-3 rounded-lg border border-border/50 bg-card/60 px-4 py-3"
              >
                <div className="size-9 shrink-0 animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="h-5 w-16 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
                  <div className="h-3.5 w-24 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
                </div>
              </div>
            ))}
          </div>
          <div className="h-4 px-1">
            <div className="h-3.5 w-36 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
          </div>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-foreground">
            {t('auto.components.stats.StatsPane.c79f073d4c', 'Usage Analytics')}
          </h3>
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

        {/* Mount only the active panel to avoid hidden layout/focus churn jittering the scroll-tracked settings page. */}
        <div key={view}>
          {usageSupport === 'checking' ? (
            activeUsageOption.id === 'overview' ? (
              <UsageOverviewLoadingState />
            ) : (
              // Panes would start reads before the host says whether it can answer them.
              <ClaudeUsageLoadingState title={activeUsageOption.label} />
            )
          ) : usageSupport === 'unsupported' && isRemoteHost ? (
            <StatsHostTooOldNotice
              name={hostName ?? t('auto.components.stats.remoteHost', 'remote host')}
            />
          ) : activeUsageOption.id === 'overview' ? (
            <UsageOverviewPane />
          ) : activeUsageOption.id === 'claude' ? (
            <ClaudeUsagePane />
          ) : activeUsageOption.id === 'codex' ? (
            <CodexUsagePane />
          ) : activeUsageOption.id === 'opencode' ? (
            <OpenCodeUsagePane />
          ) : activeUsageOption.id === 'muse' ? (
            <MuseUsagePane />
          ) : activeUsageOption.id === 'ollama' ? (
            <OllamaUsagePane />
          ) : (
            <GrokUsagePane />
          )}
        </div>
      </div>
    </div>
  )
}
