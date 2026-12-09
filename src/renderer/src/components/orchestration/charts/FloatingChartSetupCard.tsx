import React from 'react'
import { ChevronDown, ChevronUp, Loader2, Square, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ChartSetupProgressState } from './orchestration-chart-editor-store'

type FloatingChartSetupCardProps = {
  setup: ChartSetupProgressState
  onToggleMinimize: () => void
  onStop: () => void
  onOpenLiveMap: (runId: string) => void
  onDismiss: () => void
}

export function FloatingChartSetupCard({
  setup,
  onToggleMinimize,
  onStop,
  onOpenLiveMap,
  onDismiss
}: FloatingChartSetupCardProps): React.JSX.Element {
  const t = useTranslate()
  const readyCount = setup.seats.filter((s) => s.status === 'ready').length
  const totalCount = setup.seats.length
  const hasSetupFailure =
    Boolean(setup.error) || (totalCount > 0 && setup.seats.every((s) => s.status === 'failed'))

  if (setup.minimized) {
    return (
      <div
        role="status"
        className="fixed right-4 bottom-4 z-40 flex items-center gap-2 rounded-full border border-[var(--notice-border)] bg-[var(--notice-surface)] px-3 py-1.5 text-xs text-foreground shadow-[var(--shadow-notice)]"
      >
        {setup.active ? (
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
        ) : null}
        <button type="button" onClick={onToggleMinimize} className="font-medium">
          {setup.active
            ? t('orchestrationCharts.setup.pillActive', 'Setting up · {{ready}}/{{total}}', {
                ready: readyCount,
                total: totalCount
              })
            : hasSetupFailure
              ? t('orchestrationCharts.setup.pillFailed', 'Setup failed · {{ready}}/{{total}}', {
                  ready: readyCount,
                  total: totalCount
                })
              : t('orchestrationCharts.setup.pillDone', 'Team started · {{ready}}/{{total}}', {
                  ready: readyCount,
                  total: totalCount
                })}
        </button>
        <ChevronUp className="size-3.5 text-muted-foreground" />
      </div>
    )
  }

  return (
    <div
      role="status"
      className="fixed right-4 bottom-4 z-40 w-80 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-3 text-foreground shadow-[var(--shadow-notice)]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {setup.active ? (
            <Loader2 className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
          ) : null}
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold">{setup.chartName}</div>
            <div className="text-2xs text-muted-foreground">
              {setup.active
                ? t('orchestrationCharts.setup.inProgress', 'Setting up · {{ready}}/{{total}}', {
                    ready: readyCount,
                    total: totalCount
                  })
                : hasSetupFailure
                  ? t(
                      'orchestrationCharts.setup.failed',
                      'Setup failed · {{ready}}/{{total}} ready',
                      {
                        ready: readyCount,
                        total: totalCount
                      }
                    )
                  : t(
                      'orchestrationCharts.setup.complete',
                      'Launched · {{ready}}/{{total}} ready',
                      {
                        ready: readyCount,
                        total: totalCount
                      }
                    )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('orchestrationCharts.setup.minimize', 'Minimize setup')}
            onClick={onToggleMinimize}
          >
            <ChevronDown className="size-3.5" />
          </Button>
          {!setup.active ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('orchestrationCharts.setup.dismiss', 'Dismiss setup')}
              onClick={onDismiss}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      {setup.error ? (
        <p className="mt-2 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-2xs text-destructive">
          {setup.error}
        </p>
      ) : null}

      <div className="mt-2.5 max-h-40 space-y-1 overflow-y-auto scrollbar-sleek">
        {setup.seats.map((seat) => (
          <div key={seat.seatId} className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-foreground">{seat.role}</span>
            <Badge
              variant={
                seat.status === 'ready'
                  ? 'success'
                  : seat.status === 'failed'
                    ? 'destructive'
                    : seat.status === 'needs_you'
                      ? 'warning'
                      : 'compactOutline'
              }
            >
              {seat.status}
            </Badge>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center justify-end gap-1.5">
        {setup.active ? (
          <Button type="button" size="xs" variant="outline" onClick={onStop}>
            <Square className="size-3" />
            {t('orchestrationCharts.setup.stop', 'Stop')}
          </Button>
        ) : setup.runId ? (
          <Button type="button" size="xs" onClick={() => onOpenLiveMap(setup.runId!)}>
            {t('orchestrationCharts.setup.openLiveMap', 'Open Live Map')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
