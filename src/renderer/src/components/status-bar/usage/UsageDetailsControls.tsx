import React from 'react'
import { ChartColumn, ChartLine, ChartPie } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import type { UsageDetailsWindowPool } from './usage-details-model'

/** Pick the tightest measured window (lowest remaining %), falling back to the first pool. */
export function pickTightestWindowPool(
  pools: readonly UsageDetailsWindowPool[]
): UsageDetailsWindowPool | null {
  let best: UsageDetailsWindowPool | null = null
  for (const candidate of pools) {
    if (!candidate.pool) {
      continue
    }
    if (!best?.pool || candidate.pool.pooledRemainingPercent < best.pool.pooledRemainingPercent) {
      best = candidate
    }
  }
  return best ?? pools[0] ?? null
}

/** Shorten composite bucket labels ("Gemini models · Weekly" -> "Gemini weekly") for the window switcher. */
export function formatWindowSegmentLabel(label: string): string {
  const trimmed = label.trim()
  if (trimmed === '5-hour') {
    return '5h'
  }
  const sepIndex = trimmed.indexOf(' · ')
  if (sepIndex === -1) {
    return trimmed
  }
  const rawPrefix = trimmed.slice(0, sepIndex).replace(/\s+models$/i, '')
  const rawSuffix = trimmed.slice(sepIndex + 3)
  const suffix = rawSuffix === 'Weekly' ? 'weekly' : rawSuffix === '5-hour' ? '5h' : rawSuffix
  return `${rawPrefix} ${suffix}`.trim()
}

function ViewIcon({ view }: { view: UsageDetailsView }): React.JSX.Element {
  if (view === 'trend') {
    return <ChartLine className="size-3.5 shrink-0" aria-hidden />
  }
  if (view === 'pace') {
    return <ChartColumn className="size-3.5 shrink-0" aria-hidden />
  }
  return <ChartPie className="size-3.5 shrink-0" aria-hidden />
}

export function UsageDetailsAgentViewToggle({
  provider,
  agentName,
  view,
  onViewChange
}: {
  provider: string
  agentName: string
  view: UsageDetailsView
  onViewChange: (view: UsageDetailsView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<UsageDetailsView, string> = {
    ring: t('auto.components.status.bar.UsageDetails.viewRing', 'Ring'),
    trend: t('auto.components.status.bar.UsageDetails.viewTrend', 'Trend'),
    pace: t('auto.components.status.bar.UsageDetails.viewPace', 'Pace')
  }

  return (
    <ToggleGroup
      type="single"
      variant="segmented-pill"
      size="xs"
      density="compact"
      value={view}
      data-usage-agent-view-toggle={provider}
      aria-label={t(
        'auto.components.status.bar.UsageDetails.agentViewPickerAria',
        '{{agent}} chart view',
        { agent: agentName }
      )}
      onValueChange={(next) => {
        if (next === 'ring' || next === 'trend' || next === 'pace') {
          onViewChange(next)
        }
      }}
    >
      {(['ring', 'trend', 'pace'] as const).map((option) => (
        <Tooltip key={option}>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <ToggleGroupItem
                value={option}
                data-usage-agent-view={`${provider}:${option}`}
                aria-label={`${agentName} ${labels[option]}`}
                className="w-6"
              >
                <ViewIcon view={option} />
              </ToggleGroupItem>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {labels[option]}
          </TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  )
}

export function UsageDetailsWindowSegmentedControl({
  provider,
  agentName,
  pools,
  selectedKey,
  onSelect
}: {
  provider: string
  agentName: string
  pools: readonly UsageDetailsWindowPool[]
  selectedKey: string
  onSelect: (key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ToggleGroup
      type="single"
      variant="segmented-pill"
      value={selectedKey}
      data-usage-window-switcher={provider}
      aria-label={t(
        'auto.components.status.bar.UsageDetails.windowSwitcherAria',
        '{{agent}} windows',
        { agent: agentName }
      )}
      className="mx-auto max-w-full"
      onValueChange={(next) => {
        if (next) {
          onSelect(next)
        }
      }}
    >
      {pools.map((wp) => {
        const shortLabel = formatWindowSegmentLabel(wp.label)
        return (
          <ToggleGroupItem
            key={wp.key}
            value={wp.key}
            data-usage-window-segment={wp.key}
            title={wp.label}
            className="min-w-0 shrink"
          >
            <span className="truncate text-[11px]">{shortLabel}</span>
          </ToggleGroupItem>
        )
      })}
    </ToggleGroup>
  )
}
