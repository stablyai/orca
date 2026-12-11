import React, { memo } from 'react'
import { AlertCircle } from 'lucide-react'
import type { ChartValidationResult } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type {
  ChartEdge,
  ChartSeat,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { useTranslate } from '@/i18n/use-translate'
import type { ActiveChartWorkspaceContext } from './chart-rpc-client'
import { ChartEdgeInspectorForm } from './ChartEdgeInspectorForm'
import { ChartSeatInspectorForm } from './ChartSeatInspectorForm'

type ChartInspectorPanelProps = {
  blueprint: OrchestrationChartBlueprint
  selectedSeat: ChartSeat | null
  selectedEdge: ChartEdge | null
  workspace: ActiveChartWorkspaceContext | null
  validation: ChartValidationResult
  isLiveMode: boolean
  onUpdateSeat: (seatId: string, patch: Partial<ChartSeat>) => void
  onRemoveSeat: (seatId: string) => void
  onUpdateEdge: (edgeId: string, patch: Partial<ChartEdge>) => void
  onRemoveEdge: (edgeId: string) => void
  onSelect: (seatId: string | null, edgeId: string | null) => void
}

function ChartInspectorPanelInner({
  blueprint,
  selectedSeat,
  selectedEdge,
  workspace,
  validation,
  isLiveMode,
  onUpdateSeat,
  onRemoveSeat,
  onUpdateEdge,
  onRemoveEdge,
  onSelect
}: ChartInspectorPanelProps): React.JSX.Element {
  const t = useTranslate()

  if (selectedSeat) {
    return (
      <ChartSeatInspectorForm
        blueprint={blueprint}
        seat={selectedSeat}
        workspace={workspace}
        isLiveMode={isLiveMode}
        onUpdateSeat={onUpdateSeat}
        onRemoveSeat={onRemoveSeat}
      />
    )
  }

  if (selectedEdge) {
    return (
      <ChartEdgeInspectorForm
        blueprint={blueprint}
        edge={selectedEdge}
        isLiveMode={isLiveMode}
        onUpdateEdge={onUpdateEdge}
        onRemoveEdge={onRemoveEdge}
      />
    )
  }

  return (
    <aside className="scrollbar-sleek flex w-72 shrink-0 flex-col gap-3 overflow-y-auto border-l border-border bg-background p-3.5">
      <div className="border-b border-border pb-2">
        <h2 className="text-sm font-semibold text-foreground">{blueprint.name}</h2>
        <p className="text-xs text-muted-foreground">
          {t('orchestrationCharts.inspector.summary', '{{seats}} seats · {{edges}} connections', {
            seats: blueprint.seats.length,
            edges: blueprint.edges.length
          })}
        </p>
      </div>
      <div className="text-xs text-muted-foreground">
        {workspace
          ? t('orchestrationCharts.inspector.activeWorkspace', 'Workspace: {{label}} ({{kind}})', {
              label: workspace.label,
              kind: workspace.isGitRepo ? 'Git' : 'Folder'
            })
          : t('orchestrationCharts.inspector.noWorkspace', 'Select a workspace to launch a team.')}
      </div>
      {(validation.errors.length > 0 || validation.warnings.length > 0) && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('orchestrationCharts.inspector.checks', 'Checks')}
          </div>
          {[...validation.errors, ...validation.warnings].map((issue) => (
            <button
              key={`${issue.severity}:${issue.code}:${issue.seatId ?? ''}:${issue.edgeId ?? ''}:${issue.message}`}
              type="button"
              className="flex w-full items-start gap-2 rounded-md border border-border px-2.5 py-1.5 text-left text-xs hover:bg-accent"
              onClick={() => onSelect(issue.seatId ?? null, issue.edgeId ?? null)}
            >
              <AlertCircle
                className={
                  issue.severity === 'error'
                    ? 'mt-0.5 size-3.5 shrink-0 text-destructive'
                    : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'
                }
              />
              <span className="text-foreground">{issue.message}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}

export const ChartInspectorPanel = memo(ChartInspectorPanelInner)
