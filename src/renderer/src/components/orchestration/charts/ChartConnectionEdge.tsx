import React, { memo, useEffect, useState } from 'react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps
} from '@xyflow/react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ChartEdgeLiveState } from '../../../../../shared/orchestration/charts/chart-live-types'
import type { ChartEdge, ChartShape } from '../../../../../shared/orchestration/charts/chart-schema'

export type ChartConnectionEdgeData = {
  edge: ChartEdge
  shape: ChartShape
  live?: ChartEdgeLiveState
}

export type ChartConnectionFlowEdge = Edge<ChartConnectionEdgeData, 'chartConnection'>

const EDGE_STYLE_DEFAULT = {
  stroke: 'color-mix(in srgb, var(--foreground) 38%, transparent)',
  strokeWidth: 1.5
}
const EDGE_STYLE_SELECTED = {
  stroke: 'var(--foreground)',
  strokeWidth: 2
}
const EDGE_STYLE_ACTIVE_PULSE = {
  stroke: 'var(--foreground)',
  strokeWidth: 2
}
const EDGE_STYLE_QUARANTINED = {
  stroke: 'var(--destructive)',
  strokeWidth: 1.5,
  strokeDasharray: '5 4'
}
const EDGE_STYLE_QUARANTINED_SELECTED = {
  stroke: 'var(--foreground)',
  strokeWidth: 2,
  strokeDasharray: '5 4'
}

function getEdgeStyle(
  selected: boolean | undefined,
  quarantined: boolean,
  activePulse: boolean
): React.CSSProperties {
  if (quarantined) {
    return selected ? EDGE_STYLE_QUARANTINED_SELECTED : EDGE_STYLE_QUARANTINED
  }
  if (selected) {
    return EDGE_STYLE_SELECTED
  }
  return activePulse ? EDGE_STYLE_ACTIVE_PULSE : EDGE_STYLE_DEFAULT
}

function ChartConnectionEdgeInner({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data
}: EdgeProps<ChartConnectionFlowEdge>): React.JSX.Element {
  const t = useTranslate()
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition
  })

  const edge = data?.edge
  const live = data?.live
  const hasGate = Boolean(edge?.gate?.enabled)
  const rejectCount = live?.rejectCount ?? 0
  const maxRounds = live?.maxRejectRounds ?? edge?.gate?.maxRejectRounds
  const quarantined = Boolean(live?.quarantined)
  const hopAt = live?.activePulse ? (live.lastHopAt ?? null) : null
  const [expiredHopAt, setExpiredHopAt] = useState<string | null>(null)

  useEffect(() => {
    if (!hopAt) {
      return
    }
    const parsedMs = Date.parse(hopAt)
    const remainingMs = Number.isFinite(parsedMs)
      ? Math.max(0, parsedMs + 5_000 - Date.now())
      : 5_000
    const timer = setTimeout(() => {
      setExpiredHopAt(hopAt)
    }, remainingMs)
    return () => clearTimeout(timer)
  }, [hopAt])

  const activePulse = Boolean(live?.activePulse) && (hopAt === null || expiredHopAt !== hopAt)

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={cn(activePulse && 'orca-chart-edge-pulse')}
        style={getEdgeStyle(selected, quarantined, activePulse)}
      />
      {(hasGate || rejectCount > 0 || quarantined || selected) && (
        <EdgeLabelRenderer>
          <div
            style={{
              transform: `translate(-50%, -50%) translate3d(${labelX}px, ${labelY}px, 0)`
            }}
            className={cn(
              'nodrag nopan pointer-events-auto absolute rounded-full border px-2 py-0.5 text-3xs font-medium shadow-xs',
              quarantined
                ? 'border-destructive/60 bg-background text-destructive'
                : rejectCount > 0
                  ? 'border-status-warning-border bg-status-warning-background text-status-warning-text'
                  : 'border-border bg-popover text-muted-foreground'
            )}
          >
            {live?.escalatedGateId && rejectCount > 0 && maxRounds
              ? t('orchestrationCharts.edge.escalatedRejects', '{{count}}/{{max}} rejects · Gate', {
                  count: rejectCount,
                  max: maxRounds
                })
              : quarantined
                ? t('orchestrationCharts.edge.quarantined', 'Quarantined')
                : rejectCount > 0 && maxRounds
                  ? t('orchestrationCharts.edge.rejects', '{{count}}/{{max}} rejects', {
                      count: rejectCount,
                      max: maxRounds
                    })
                  : hasGate
                    ? t('orchestrationCharts.edge.gateMax', 'Gate · max {{max}}', {
                        max: edge?.gate?.maxRejectRounds ?? 2
                      })
                    : edge?.kind === 'manages'
                      ? t('orchestrationCharts.edge.manages', 'manages')
                      : t('orchestrationCharts.edge.handoff', 'handoff')}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

export const ChartConnectionEdge = memo(ChartConnectionEdgeInner)
