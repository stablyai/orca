import React, { memo } from 'react'
import { Plus, Sparkles, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { CHART_ROLE_DND_MIME } from './ChartCanvas'
import { CHART_ROLE_TEMPLATES, type ChartRoleTemplate } from './orchestration-chart-defaults'

type ChartPresetsRailProps = {
  activeShape: ChartShape
  activeChartId: string
  savedCharts: readonly OrchestrationChartBlueprint[]
  isLiveMode: boolean
  onSelectChart: (chart: OrchestrationChartBlueprint) => void
  onDeleteChart: (chart: OrchestrationChartBlueprint) => void
  onOpenNewChart: () => void
  onOpenDescribeAi: () => void
  onAddSeatTemplate: (template: ChartRoleTemplate) => void
}

function ChartPresetsRailInner({
  activeShape,
  activeChartId,
  savedCharts,
  isLiveMode,
  onSelectChart,
  onDeleteChart,
  onOpenNewChart,
  onOpenDescribeAi,
  onAddSeatTemplate
}: ChartPresetsRailProps): React.JSX.Element {
  const t = useTranslate()
  const projectCharts = savedCharts.filter((c) => c.scope === 'project')
  const profileCharts = savedCharts.filter((c) => c.scope !== 'project')
  const roleTemplates = CHART_ROLE_TEMPLATES.filter((tpl) => tpl.shapes.includes(activeShape))

  const renderChartList = (label: string, list: readonly OrchestrationChartBlueprint[]) => (
    <div className="space-y-1">
      <div className="px-2 pt-2 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </div>
      {list.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {t('orchestrationCharts.rail.noneSaved', 'None saved yet')}
        </p>
      ) : (
        list.map((chart) => {
          const isCurrent = chart.id === activeChartId
          return (
            <div
              key={`${chart.scope}:${chart.id}`}
              className={cn(
                'group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors',
                isCurrent ? 'bg-accent text-foreground' : 'text-foreground/80 hover:bg-accent'
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center justify-between gap-1.5 text-left"
                onClick={() => onSelectChart(chart)}
              >
                <span className="truncate font-medium">{chart.name}</span>
                <Badge variant="compactSubtle" className="shrink-0">
                  {chart.shape === 'hierarchy'
                    ? t('orchestrationCharts.shape.orgShort', 'Org')
                    : t('orchestrationCharts.shape.pipeShort', 'Pipe')}
                </Badge>
              </button>
              <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t('orchestrationCharts.rail.deleteChart', 'Delete chart')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDeleteChart(chart)
                  }}
                >
                  <Trash2 className="size-3 text-muted-foreground" />
                </Button>
              </span>
            </div>
          )
        })
      )}
    </div>
  )

  return (
    <aside className="scrollbar-sleek flex w-52 shrink-0 flex-col overflow-y-auto border-r border-border bg-background p-2.5">
      <div className="flex items-center gap-1.5 pb-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="flex-1 justify-start"
          disabled={isLiveMode}
          onClick={onOpenNewChart}
        >
          <Plus className="size-3.5" />
          {t('orchestrationCharts.rail.newChart', 'New chart')}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={isLiveMode}
          onClick={onOpenDescribeAi}
        >
          <Sparkles className="size-3.5" />
          {t('orchestrationCharts.rail.ai', 'AI')}
        </Button>
      </div>

      {renderChartList(
        t('orchestrationCharts.rail.projectCharts', 'Project (.orca)'),
        projectCharts
      )}
      {renderChartList(
        t('orchestrationCharts.rail.profileCharts', 'Profile presets'),
        profileCharts
      )}

      {!isLiveMode ? (
        <div className="mt-3 space-y-1 border-t border-border pt-2">
          <div className="px-2 pt-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('orchestrationCharts.rail.roles', 'Add roles (drag or click)')}
          </div>
          {roleTemplates.map((template) => (
            <button
              key={template.id}
              type="button"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(CHART_ROLE_DND_MIME, JSON.stringify(template))
                event.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => onAddSeatTemplate(template)}
              className="flex w-full items-center justify-between rounded-md border border-border/60 bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent"
            >
              <span className="truncate font-medium text-foreground">{template.role}</span>
              <span className="font-mono text-2xs text-muted-foreground">{template.agentId}</span>
            </button>
          ))}
        </div>
      ) : null}
    </aside>
  )
}

export const ChartPresetsRail = memo(ChartPresetsRailInner)
