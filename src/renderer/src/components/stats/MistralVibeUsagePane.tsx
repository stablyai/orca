import { MistralVibeAnalyticsPane } from './MistralVibeAnalyticsPane'
import { useMistralVibeUsage } from './use-mistral-vibe-usage'
import { CalendarClock, RefreshCw } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { Button } from '../ui/button'
import { StatCard } from './StatCard'
import { formatUpdatedAt } from './usage-formatters'

export function MistralVibeUsageView({
  reading,
  configured,
  pending,
  error,
  onRefresh,
  onAccounts
}: {
  reading: ProviderRateLimits | null
  configured: boolean | undefined
  pending: boolean
  error: string | null
  onRefresh: () => void
  onAccounts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const monthly = reading?.monthly
  return (
    <div
      className="space-y-4 rounded-lg border border-border/60 bg-card/30 p-4"
      data-testid="mistral-vibe-usage-pane"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <AgentIcon agent="mistral-vibe" size={16} />
            {t('auto.lib.agent.catalog.ca73055bd0', 'Mistral Vibe')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {formatUpdatedAt(reading?.updatedAt ?? null, t, locale)}
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={pending} onClick={onRefresh}>
          <RefreshCw className={`size-3.5 ${pending ? 'animate-spin' : ''}`} />
          {t('auto.components.stats.MistralVibeUsagePane.refresh', 'Refresh')}
        </Button>
      </div>
      {monthly ? (
        <div className="grid grid-cols-2 gap-3">
          <StatCard
            label={t(
              'auto.components.stats.MistralVibeUsagePane.allowance',
              'Monthly allowance used'
            )}
            value={`${Math.round(monthly.usedPercent)}%`}
            icon={<AgentIcon agent="mistral-vibe" size={16} />}
          />
          <StatCard
            label={t('auto.components.stats.MistralVibeUsagePane.reset', 'Resets')}
            value={
              monthly.resetsAt
                ? new Date(monthly.resetsAt).toLocaleDateString(locale, {
                    month: 'short',
                    day: 'numeric'
                  })
                : '—'
            }
            icon={<CalendarClock className="size-4" />}
          />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {pending
            ? t('auto.components.stats.MistralVibeUsagePane.loading', 'Reading Mistral Vibe usage…')
            : (error ??
              reading?.error ??
              (configured !== false
                ? t(
                    'auto.components.stats.MistralVibeUsagePane.unavailable',
                    'No usage reading is available.'
                  )
                : t(
                    'auto.components.stats.MistralVibeUsagePane.empty',
                    'Set up Mistral Vibe in AI provider accounts to read your allowance.'
                  )))}
        </p>
      )}
      {monthly && (error || reading?.error) ? (
        <p className="text-sm text-muted-foreground">{error ?? reading?.error}</p>
      ) : null}
      {reading?.planType ? (
        <p className="text-xs text-muted-foreground">{reading.planType}</p>
      ) : null}
      <Button size="sm" variant="outline" onClick={onAccounts}>
        {t('auto.components.stats.MistralVibeUsagePane.accounts', 'AI provider accounts')}
      </Button>
    </div>
  )
}

export function MistralVibeUsagePane(): React.JSX.Element {
  const usage = useMistralVibeUsage()
  return (
    <div className="space-y-4">
      <MistralVibeUsageView
        reading={usage.reading}
        configured={usage.known ? usage.configured : undefined}
        pending={usage.pending}
        error={usage.error}
        onRefresh={() => void usage.refresh()}
        onAccounts={usage.openAccounts}
      />
      <MistralVibeAnalyticsPane />
    </div>
  )
}
