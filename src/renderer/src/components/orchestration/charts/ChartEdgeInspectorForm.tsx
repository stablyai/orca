import React from 'react'
import { Trash2 } from 'lucide-react'
import type {
  ChartEdge,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

type ChartEdgeInspectorFormProps = {
  blueprint: OrchestrationChartBlueprint
  edge: ChartEdge
  isLiveMode: boolean
  onUpdateEdge: (edgeId: string, patch: Partial<ChartEdge>) => void
  onRemoveEdge: (edgeId: string) => void
}

export function ChartEdgeInspectorForm({
  blueprint,
  edge,
  isLiveMode,
  onUpdateEdge,
  onRemoveEdge
}: ChartEdgeInspectorFormProps): React.JSX.Element {
  const t = useTranslate()
  const sourceSeat = blueprint.seats.find((s) => s.id === edge.source)
  const targetSeat = blueprint.seats.find((s) => s.id === edge.target)
  const gate = edge.gate ?? { enabled: false, maxRejectRounds: 2, criteria: '' }

  return (
    <aside className="scrollbar-sleek flex w-72 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border bg-background p-3.5">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            {sourceSeat?.role ?? edge.source} → {targetSeat?.role ?? edge.target}
          </h2>
          <Badge variant="compactOutline" className="mt-1">
            {edge.kind}
          </Badge>
        </div>
        {!isLiveMode ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('orchestrationCharts.inspector.removeEdge', 'Remove connection')}
            onClick={() => onRemoveEdge(edge.id)}
          >
            <Trash2 className="size-3.5 text-muted-foreground" />
          </Button>
        ) : null}
      </div>

      {edge.kind === 'handoff' ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <Label htmlFor="chart-edge-gate">
                {t('orchestrationCharts.inspector.qualityGate', 'Quality gate')}
              </Label>
              <p className="text-2xs text-muted-foreground">
                {t(
                  'orchestrationCharts.inspector.qualityGateHint',
                  'Allow downstream seat to reject work back for retries.'
                )}
              </p>
            </div>
            <Switch
              id="chart-edge-gate"
              size="compact"
              disabled={isLiveMode}
              checked={gate.enabled}
              onCheckedChange={(enabled) => onUpdateEdge(edge.id, { gate: { ...gate, enabled } })}
            />
          </div>

          {gate.enabled ? (
            <>
              <div className="space-y-1.5">
                <Label>{t('orchestrationCharts.inspector.maxRounds', 'Max reject rounds')}</Label>
                <Select
                  disabled={isLiveMode}
                  value={String(gate.maxRejectRounds)}
                  onValueChange={(value) =>
                    onUpdateEdge(edge.id, { gate: { ...gate, maxRejectRounds: Number(value) } })
                  }
                >
                  <SelectTrigger className="w-full" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="chart-edge-criteria">
                  {t('orchestrationCharts.inspector.criteria', 'Acceptance criteria')}
                </Label>
                <Textarea
                  id="chart-edge-criteria"
                  rows={3}
                  disabled={isLiveMode}
                  value={gate.criteria ?? ''}
                  onChange={(e) =>
                    onUpdateEdge(edge.id, { gate: { ...gate, criteria: e.target.value } })
                  }
                />
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'orchestrationCharts.inspector.managesHint',
            'Hierarchy connections enforce manager-to-direct-report routing in orcad.'
          )}
        </p>
      )}
    </aside>
  )
}
