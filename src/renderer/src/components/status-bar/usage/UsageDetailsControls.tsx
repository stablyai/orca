import React from 'react'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogTitle } from '@/components/ui/dialog'
import { formatTimeAgo } from './provider-usage-panel'
import { ChartColumn, ChartLine, ChartPie, X } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import type { UsageDetailsWindowPool } from './usage-details-model'
import { UsageMachineIcon } from './UsageMachineIcon'
import { UsageOptionsMenu } from './UsageOptionsMenu'
import type { UsageMachineView } from './use-usage-host-options'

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

export function UsageDetailsViewToggle({
  view,
  onViewChange
}: {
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
      data-usage-view-toggle=""
      aria-label={t('auto.components.status.bar.UsageDetails.viewPickerAria', 'Chart view')}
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
                data-usage-view={option}
                aria-label={labels[option]}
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

export function UsageDetailsDialogHeader({
  view,
  onViewChange,
  hasCharts,
  lastUpdatedAt,
  isUpdating,
  machine
}: {
  view: UsageDetailsView
  onViewChange: (view: UsageDetailsView) => void
  hasCharts: boolean
  lastUpdatedAt: number | null
  isUpdating?: boolean
  /** The usage popover's machine choice; the same options menu changes it here. */
  machine?: UsageMachineView
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
      <div className="flex min-w-0 items-baseline gap-2">
        <DialogTitle size="compact" className="shrink-0">
          {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
        </DialogTitle>
        {isUpdating ? (
          <span data-usage-details-updating className="truncate text-xs text-muted-foreground">
            {t('auto.components.status.bar.UsageDetails.updating', 'Updating…')}
          </span>
        ) : lastUpdatedAt !== null ? (
          <span className="truncate text-xs text-muted-foreground">
            {t('auto.components.status.bar.UsageDetails.updatedAgo', 'Updated {{time}}', {
              time: formatTimeAgo(lastUpdatedAt, t)
            })}
          </span>
        ) : null}
        {machine ? (
          // Why: an icon-only flex item has no text baseline, so center it in the baseline row.
          <span className="self-center">
            <UsageMachineIcon machine={machine} />
          </span>
        ) : null}
      </div>
      <div className="flex h-7 shrink-0 items-center gap-2">
        {hasCharts ? <UsageDetailsViewToggle view={view} onViewChange={onViewChange} /> : null}
        <UsageOptionsMenu machine={machine} showView={false} />
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-toolbar"
            aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
          >
            <X className="size-4" />
          </Button>
        </DialogClose>
      </div>
    </div>
  )
}
