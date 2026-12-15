import React from 'react'
import { CollapsePresence } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { summarizeAutomationRunUsage } from '../../../../../shared/automations/history/automation-usage-summary'
import { formatAutomationDateTime, formatAutomationRelativeTime } from '../automation-page-parts'
import { getLocalAutomationLastRunSnapshot } from '../listing/automation-list-last-run'
import { automationNextRunDisplay } from './automation-when-label'
import type { AutomationLastRunTone } from '../../../../../shared/automation-last-run'
import { formatAutomationCost, formatAutomationTokens } from '../runs/automation-usage-model'
import { unpricedCostLabel } from '@/components/stats/unpriced-cost-label'
import { formatPromptCacheFloor, promptCacheCellText } from '../runs/automation-prompt-cache-model'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

function HealthCell({
  label,
  value,
  detail,
  tone,
  title,
  onClick
}: {
  label: string
  value: string
  detail?: string | null
  tone?: AutomationLastRunTone
  title?: string
  onClick?: () => void
}): React.JSX.Element {
  const failed = tone === 'failed'
  const showDot = tone !== undefined && tone !== 'never'
  const content = (
    <>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={cn(
          'mt-1 flex min-w-0 items-center gap-2 text-base font-semibold',
          failed && 'text-destructive'
        )}
      >
        {showDot ? (
          <span
            className={cn(
              'size-2 shrink-0 rounded-full',
              failed
                ? 'bg-destructive'
                : tone === 'succeeded'
                  ? 'bg-status-success'
                  : tone === 'running'
                    ? 'animate-pulse bg-foreground motion-reduce:animate-none'
                    : 'bg-muted-foreground/70'
            )}
            aria-hidden="true"
          />
        ) : null}
        <span className="truncate tabular-nums">{value}</span>
      </div>
      <CollapsePresence value={detail || null}>
        {(shown) => (
          <div className="truncate pt-0.5 text-xs text-muted-foreground tabular-nums" title={shown}>
            {shown}
          </div>
        )}
      </CollapsePresence>
    </>
  )
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 bg-background px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
      title={title}
    >
      {content}
    </button>
  ) : (
    <div className="min-w-0 bg-background px-4 py-3" title={title}>
      {content}
    </div>
  )
}

/** At-a-glance run health: what happened last, what happens next, what it has cost, and its cache hits. */
export function AutomationDetailHealth({
  automation,
  runs,
  latestRun,
  now,
  pausedBot,
  runsUnavailable = false,
  onOpenRun
}: {
  automation: Automation
  runs: AutomationRun[]
  /** The history read failed: spend is unknown, not zero. */
  runsUnavailable?: boolean
  latestRun: AutomationRun | undefined
  now: number
  pausedBot?: string
  onOpenRun?: (run: AutomationRun) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()

  const lastRun = getLocalAutomationLastRunSnapshot(automation, latestRun, t)
  // The snapshot uses the run's listed time (its slot), the same time the list and rows show.
  const lastRunAt = lastRun.at
  const lastRunRelative = formatAutomationRelativeTime(lastRunAt, now, t, intlLocale)
  const lastRunWhen = lastRunAt ? formatAutomationDateTime(lastRunAt, t, intlLocale) : null
  const lastRunValue =
    lastRun.tone === 'never'
      ? t('auto.components.automations.AutomationDetail.notRunYet', 'Not run yet')
      : lastRun.statusLabel || lastRunRelative || formatAutomationDateTime(null, t, intlLocale)
  const lastRunDetail =
    lastRun.tone === 'never'
      ? null
      : lastRun.statusLabel && lastRunRelative && lastRunWhen
        ? `${lastRunRelative} · ${lastRunWhen}`
        : lastRunWhen

  const nextRun = automationNextRunDisplay(automation, now, t, intlLocale, pausedBot)
  const nextRunDetail = nextRun.scheduledAt
    ? formatAutomationDateTime(nextRun.scheduledAt, t, intlLocale)
    : null

  const usage = summarizeAutomationRunUsage(runs)
  const hasUsage = usage.knownRuns > 0
  // Why: after a failed refresh the retained runs are stale; don't present their totals.
  const usageValue = runsUnavailable
    ? t('auto.components.automations.AutomationDetail.usageUnavailable', 'Unavailable')
    : hasUsage
      ? formatAutomationCost(usage, t)
      : usage.unavailableRuns > 0
        ? t('auto.components.automations.AutomationDetail.usageUnavailable', 'Unavailable')
        : t('auto.components.automations.AutomationDetail.noRuns', 'No runs')
  const usageDetail =
    hasUsage && !runsUnavailable
      ? t(
          'auto.components.automations.AutomationDetail.usageDetail',
          '{{tokens}} tokens · {{known}}/{{count}} runs reported',
          {
            tokens: formatAutomationTokens(usage.totalTokens, intlLocale),
            known: usage.knownRuns,
            count: runs.length,
            defaultValue_one: '{{tokens}} tokens · {{known}}/{{count}} run reported'
          }
        )
      : null
  const promptCache = runsUnavailable
    ? {
        value: t('auto.components.automations.AutomationDetail.usageUnavailable', 'Unavailable'),
        detail: null
      }
    : promptCacheCellText(usage.promptCache, runs.length, t, intlLocale)

  return (
    <div className="@container overflow-hidden rounded-lg border border-border/60">
      <div className="grid grid-cols-1 gap-px bg-border/60 @[30rem]:grid-cols-2 @[48rem]:grid-cols-4">
        <HealthCell
          label={t('auto.components.automations.AutomationDetail.a7c312430d', 'Last run')}
          value={lastRunValue}
          detail={lastRunDetail}
          tone={lastRun.tone}
          onClick={latestRun && onOpenRun ? () => onOpenRun(latestRun) : undefined}
        />
        <HealthCell
          label={t('auto.components.automations.AutomationDetail.578ff46987', 'Next run')}
          value={nextRun.label}
          detail={nextRunDetail}
        />
        <HealthCell
          label={unpricedCostLabel(
            t('auto.components.automations.AutomationDetail.401f40ae79', 'Est. spend'),
            runsUnavailable ? null : usage,
            t
          )}
          value={usageValue}
          detail={usageDetail}
        />
        <HealthCell
          label={t('auto.components.automations.promptCache.label', 'Prompt cache')}
          value={promptCache.value}
          detail={promptCache.detail}
          title={t(
            'auto.components.automations.promptCache.title',
            'Share of prompt tokens served from the provider cache, for first and resumed runs. Runs under {{floor}} prompt tokens are left out of the rates.',
            { floor: formatPromptCacheFloor(intlLocale) }
          )}
        />
      </div>
    </div>
  )
}
