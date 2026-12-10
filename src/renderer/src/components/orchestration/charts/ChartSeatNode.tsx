import React, { memo } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { ExternalLink, RefreshCw, Sparkles, TrendingUp, AlertTriangle } from 'lucide-react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ChartSeatLiveState } from '../../../../../shared/orchestration/charts/chart-live-types'
import type { ChartSeat, ChartShape } from '../../../../../shared/orchestration/charts/chart-schema'

export type ChartSeatNodeData = {
  seat: ChartSeat
  shape: ChartShape
  isLiveMode: boolean
  connectTargetState: 'valid' | 'invalid' | null
  live?: ChartSeatLiveState
  onJump?: (live: ChartSeatLiveState) => void
  onRebind?: (seatId: string) => void
  onPromote?: (seatId: string) => void
  onResolveGate?: (gateId: string, resolution: string) => void
}

export type ChartSeatFlowNode = Node<ChartSeatNodeData, 'chartSeat'>

const WORKSPACE_LABEL_KEY: Record<ChartSeat['workspaceMode'], string> = {
  current: 'current',
  'new-child': 'new child',
  'new-top-level': 'new branch',
  existing: 'existing'
}

function statusBadgeVariant(
  status: ChartSeatLiveState['status']
): 'default' | 'secondary' | 'outline' | 'destructive' | 'warning' | 'success' {
  switch (status) {
    case 'running':
      return 'default'
    case 'done':
      return 'success'
    case 'needs_you':
      return 'warning'
    case 'failed':
      return 'destructive'
    case 'vacant':
    case 'waiting':
    case 'starting':
    case 'idle':
      return 'outline'
  }
}

function ChartSeatNodeInner({ data, selected }: NodeProps<ChartSeatFlowNode>): React.JSX.Element {
  const t = useTranslate()
  const { seat, shape, isLiveMode, connectTargetState, live } = data
  const isPipeline = shape === 'pipeline'
  const showTargetHandle = isPipeline ? Position.Left : Position.Top
  const showSourceHandle = isPipeline ? Position.Right : Position.Bottom
  const tuiAgent = seat.agentId !== 'auto' && isTuiAgent(seat.agentId) ? seat.agentId : null
  const canRecover =
    isLiveMode &&
    shape === 'hierarchy' &&
    live &&
    (live.status === 'failed' || live.status === 'vacant' || Boolean(live.orphanedBranch))

  return (
    <div
      data-testid={`chart-seat-node-${seat.id}`}
      className={cn(
        'w-56 rounded-xl border bg-card px-3 py-2.5 text-card-foreground shadow-xs transition-[opacity,box-shadow,border-color]',
        selected ? 'border-foreground ring-2 ring-ring' : 'border-border',
        connectTargetState === 'valid' && 'border-foreground ring-2 ring-ring',
        connectTargetState === 'invalid' && 'opacity-40',
        live?.status === 'vacant' && 'border-dashed opacity-75'
      )}
    >
      <Handle
        type="target"
        position={showTargetHandle}
        isConnectable={!isLiveMode}
        className={isLiveMode ? 'opacity-0 pointer-events-none' : undefined}
      />

      <div className="flex items-start gap-2">
        <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground">
          {tuiAgent ? (
            <AgentVariantIcon agent={tuiAgent} size={14} />
          ) : (
            <Sparkles className="size-3.5 text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-semibold text-foreground">{seat.role}</span>
            {live ? (
              <>
                <Badge variant={statusBadgeVariant(live.status)}>
                  {live.status.replace('_', ' ')}
                </Badge>
                <span className="sr-only" role="status" aria-live="polite">
                  {`${seat.role}: ${live.status.replace('_', ' ')}`}
                </span>
              </>
            ) : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
            <span className="font-mono">{seat.agentId}</span>
            {seat.model ? <span className="truncate">· {seat.model}</span> : null}
          </div>
        </div>
      </div>

      {seat.brief.trim() ? (
        <p className="mt-2 line-clamp-2 text-2xs leading-snug text-muted-foreground">
          {seat.brief.trim()}
        </p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Badge variant="compactSubtle">{WORKSPACE_LABEL_KEY[seat.workspaceMode]}</Badge>
        {seat.hostEnvironmentId ? (
          <Badge variant="hostContext">{seat.hostEnvironmentId}</Badge>
        ) : null}
        {seat.chainEndsHere ? (
          <Badge variant="compactOutline">
            {t('orchestrationCharts.seat.chainEnds', 'ends here')}
          </Badge>
        ) : null}
      </div>

      {live?.progressNote ? (
        <p className="mt-2 line-clamp-2 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-2xs text-foreground">
          {live.progressNote}
        </p>
      ) : null}

      {live?.orphanedBranch ? (
        <div className="mt-2 flex items-center gap-1 text-2xs text-destructive">
          <AlertTriangle className="size-3 shrink-0" />
          <span>{t('orchestrationCharts.seat.orphanedBranch', 'Manager down (quarantined)')}</span>
        </div>
      ) : null}

      {isLiveMode && live?.pendingGateId && data.onResolveGate ? (
        <SecuritySurface>
          <div
            className="nodrag nopan mt-2 space-y-1.5 rounded-lg border border-border bg-background p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-2xs font-medium text-foreground">
              {t('orchestrationCharts.seat.gateEscalated', 'Quality gate waiting on you')}
            </p>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                onClick={() => data.onResolveGate?.(live.pendingGateId!, 'Accept and continue')}
              >
                {t('orchestrationCharts.gate.accept', 'Accept')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() =>
                  data.onResolveGate?.(live.pendingGateId!, 'Retry upstream once more')
                }
              >
                {t('orchestrationCharts.gate.retryCompact', 'Retry')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => data.onResolveGate?.(live.pendingGateId!, 'Stop pipeline')}
              >
                {t('orchestrationCharts.gate.stop', 'Stop')}
              </Button>
            </div>
          </div>
        </SecuritySurface>
      ) : null}

      {isLiveMode && live && (live.openTarget || canRecover || live.pendingApprovalsCount > 0) ? (
        <div
          className="nodrag nopan mt-2 flex flex-wrap items-center gap-1 border-t border-border/60 pt-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          {live.pendingApprovalsCount > 0 ? (
            <Badge variant="warning">
              {t('orchestrationCharts.seat.pendingApprovals', '{{count}} approval', {
                count: live.pendingApprovalsCount
              })}
            </Badge>
          ) : null}
          {live.openTarget && data.onJump ? (
            <Button
              type="button"
              size="xs-compact"
              variant="ghost"
              onClick={() => data.onJump?.(live)}
            >
              <ExternalLink className="size-3" />
              {t('orchestrationCharts.seat.openSession', 'Open')}
            </Button>
          ) : null}
          {canRecover && data.onRebind ? (
            <Button
              type="button"
              size="xs-compact"
              variant="outline"
              onClick={() => data.onRebind?.(seat.id)}
            >
              <RefreshCw className="size-3" />
              {t('orchestrationCharts.seat.rebind', 'Rebind')}
            </Button>
          ) : null}
          {canRecover && data.onPromote ? (
            <Button
              type="button"
              size="xs-compact"
              variant="outline"
              onClick={() => data.onPromote?.(seat.id)}
            >
              <TrendingUp className="size-3" />
              {t('orchestrationCharts.seat.promote', 'Promote')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Handle
        type="source"
        position={showSourceHandle}
        isConnectable={!isLiveMode}
        className={isLiveMode ? 'opacity-0 pointer-events-none' : undefined}
      />
    </div>
  )
}

function areChartSeatNodePropsEqual(
  prev: NodeProps<ChartSeatFlowNode>,
  next: NodeProps<ChartSeatFlowNode>
): boolean {
  return prev.selected === next.selected && Object.is(prev.data, next.data)
}

export const ChartSeatNode = memo(ChartSeatNodeInner, areChartSeatNodePropsEqual)
