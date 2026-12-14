import React, { useMemo, useState } from 'react'
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react'
import { getPipelineStageOrder } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type {
  ChartRunSnapshot,
  ChartRunSummary,
  ChartSeatLiveState
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { openOrchestrationCrewAgent } from '@/lib/agent-session/open/open-agent-message-sender'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SecuritySurface } from '@/components/ui/security-surface'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ChartRefusalsDrawer } from './ChartRefusalsDrawer'
import {
  rpcPromoteChartSeat,
  rpcRebindChartSeat,
  rpcResolveDecisionGate,
  type ActiveChartWorkspaceContext
} from './chart-rpc-client'

type ChartLiveMapOverlayProps = {
  target: RuntimeClientTarget
  workspace: ActiveChartWorkspaceContext | null
  runs: readonly ChartRunSummary[]
  activeRunId: string | null
  snapshot: ChartRunSnapshot | null
  loading: boolean
  error: string | null
  onSelectRunId: (runId: string) => void
  onRefreshRuns: () => void
  onSelectSeat: (seatId: string) => void
  onActionCompleted: () => void
  rebindSeatId: string | null
  onRebindSeatIdChange: (seatId: string | null) => void
}

export function ChartLiveMapOverlay({
  target,
  workspace,
  runs,
  activeRunId,
  snapshot,
  loading,
  error,
  onSelectRunId,
  onRefreshRuns,
  onSelectSeat,
  onActionCompleted,
  rebindSeatId,
  onRebindSeatIdChange
}: ChartLiveMapOverlayProps): React.JSX.Element {
  const t = useTranslate()
  const [refusalsOpen, setRefusalsOpen] = useState(false)
  const [rebindAgentId, setRebindAgentId] = useState<string>('codex')
  const [rebindTerminal, setRebindTerminal] = useState<string>('')
  const [rebindError, setRebindError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState(false)
  const snapshotReady = Boolean(snapshot && snapshot.runId === activeRunId && !loading)

  const pipelineStages = useMemo(() => {
    if (!snapshot || snapshot.blueprint.shape !== 'pipeline') {
      return []
    }
    const order = getPipelineStageOrder(snapshot.blueprint)
    const seatById = new Map(snapshot.seats.map((s) => [s.seatId, s]))
    return order
      .map((id) => seatById.get(id))
      .filter((seat): seat is ChartSeatLiveState => Boolean(seat))
  }, [snapshot])

  const gatedSeats = useMemo(
    () =>
      snapshot?.seats.filter((s) => Boolean(s.pendingGateId) || s.pendingApprovalsCount > 0) ?? [],
    [snapshot]
  )

  const handleJump = (seat: ChartSeatLiveState) => {
    const rawTarget = seat.openTarget
    const openTarget =
      rawTarget?.kind === 'chat' && !rawTarget.worktreeId && workspace?.workspaceId
        ? { ...rawTarget, worktreeId: workspace.workspaceId }
        : rawTarget
    void openOrchestrationCrewAgent(
      {
        partyKey: seat.seatId,
        role: 'worker',
        label: seat.role,
        agentKind: seat.agentId,
        status: seat.status,
        ...(openTarget ? { openTarget } : {})
      },
      target
    )
  }

  const closeRebindDialog = () => {
    setRebindError(null)
    onRebindSeatIdChange(null)
  }

  const handleRebindSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeRunId || !rebindSeatId || busyAction || !snapshotReady) {
      return
    }
    setBusyAction(true)
    setRebindError(null)
    try {
      const res = await rpcRebindChartSeat(target, {
        runId: activeRunId,
        seatId: rebindSeatId,
        ...(workspace ? { worktreeId: workspace.workspaceId } : {}),
        ...(rebindTerminal.trim()
          ? { terminal: rebindTerminal.trim() }
          : { agentId: rebindAgentId })
      })
      if (!res.rebound) {
        setRebindError(
          res.receipt?.error ?? t('orchestrationCharts.rebind.failed', 'Failed to rebind seat.')
        )
        setBusyAction(false)
        return
      }
      setRebindError(null)
      onRebindSeatIdChange(null)
      setRebindTerminal('')
      onActionCompleted()
    } catch (err) {
      setRebindError(err instanceof Error ? err.message : String(err))
    }
    setBusyAction(false)
  }

  return (
    <div className="shrink-0 space-y-2 border-b border-border bg-card/60 px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t('orchestrationCharts.live.runLabel', 'Live run')}
          </span>
          <Select
            value={activeRunId ?? ''}
            onValueChange={onSelectRunId}
            disabled={runs.length === 0}
          >
            <SelectTrigger size="xs" className="min-w-56">
              <SelectValue
                placeholder={t('orchestrationCharts.live.selectRun', 'Select an orchestration run')}
              />
            </SelectTrigger>
            <SelectContent>
              {runs.map((run) => (
                <SelectItem key={run.runId} value={run.runId}>
                  {run.chartName} · {run.objective}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('orchestrationCharts.live.refreshRuns', 'Refresh live runs')}
            onClick={onRefreshRuns}
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant={snapshot && snapshot.refusals.length > 0 ? 'outline' : 'ghost'}
            onClick={() => setRefusalsOpen(true)}
          >
            <ShieldAlert className="size-3.5" />
            {t('orchestrationCharts.live.refusalsButton', 'Refusals')}
            <Badge variant="compactMuted">{snapshot?.refusals.length ?? 0}</Badge>
          </Button>
        </div>
      </div>

      {error ? (
        <div className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {pipelineStages.length > 0 ? (
        <div className="scrollbar-sleek flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {pipelineStages.map((stage, idx) => (
            <React.Fragment key={stage.seatId}>
              <button
                type="button"
                onClick={() => onSelectSeat(stage.seatId)}
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-2xs hover:bg-accent"
              >
                <span className="font-medium text-foreground">{stage.role}</span>
                <Badge variant="compactOutline">{stage.status.replace('_', ' ')}</Badge>
              </button>
              {idx < pipelineStages.length - 1 ? (
                <span className="text-xs text-muted-foreground">→</span>
              ) : null}
            </React.Fragment>
          ))}
        </div>
      ) : null}

      {gatedSeats.length > 0 ? (
        <SecuritySurface>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs">
            <span className="font-medium text-foreground">
              {t('orchestrationCharts.live.attentionNeeded', 'Needs your decision:')}
            </span>
            {gatedSeats.map((seat) => (
              <div key={seat.seatId} className="flex items-center gap-1.5">
                <span className="text-muted-foreground">{seat.role}</span>
                {seat.pendingGateId ? (
                  <Button
                    type="button"
                    size="xs"
                    disabled={busyAction || !snapshotReady}
                    onClick={() => {
                      setBusyAction(true)
                      void rpcResolveDecisionGate(
                        target,
                        seat.pendingGateId!,
                        'Accept and continue'
                      ).finally(() => {
                        setBusyAction(false)
                        onActionCompleted()
                      })
                    }}
                  >
                    {t('orchestrationCharts.gate.accept', 'Accept')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => handleJump(seat)}
                  >
                    {t('orchestrationCharts.live.openApprovals', 'Open ({{count}})', {
                      count: seat.pendingApprovalsCount
                    })}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </SecuritySurface>
      ) : null}

      <ChartRefusalsDrawer
        open={refusalsOpen}
        refusals={snapshot?.refusals ?? []}
        onOpenChange={setRefusalsOpen}
      />

      <Dialog open={Boolean(rebindSeatId)} onOpenChange={(o) => !o && closeRebindDialog()}>
        <DialogContent surface="security" size="confirm">
          <DialogHeader>
            <DialogTitle>{t('orchestrationCharts.rebind.title', 'Rebind vacant seat')}</DialogTitle>
            <DialogDescription>
              {t(
                'orchestrationCharts.rebind.description',
                'Attach a replacement agent or running terminal handle to seat "{{seatId}}".',
                { seatId: rebindSeatId ?? '' }
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleRebindSubmit(e)} className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t('orchestrationCharts.rebind.agent', 'Spawn replacement agent')}</Label>
              <Select value={rebindAgentId} onValueChange={setRebindAgentId}>
                <SelectTrigger className="w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="codex">
                    {t('orchestrationCharts.agent.codex', 'Codex')}
                  </SelectItem>
                  <SelectItem value="claude">
                    {t('orchestrationCharts.agent.claude', 'Claude')}
                  </SelectItem>
                  <SelectItem value="gemini">
                    {t('orchestrationCharts.agent.gemini', 'Gemini')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rebind-terminal">
                {t('orchestrationCharts.rebind.terminalOptional', 'Or existing terminal handle')}
              </Label>
              <Input
                id="rebind-terminal"
                value={rebindTerminal}
                placeholder={t('orchestrationCharts.rebind.terminalPlaceholder', 'term_...')}
                onChange={(e) => setRebindTerminal(e.target.value)}
              />
            </div>
            {rebindError ? <DialogError>{rebindError}</DialogError> : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={closeRebindDialog}>
                {t('components.ui.dialog.cancel', 'Cancel')}
              </Button>
              <Button type="submit" disabled={busyAction || !snapshotReady}>
                {t('orchestrationCharts.seat.rebind', 'Rebind')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function createLiveSeatActionHandlers(args: {
  target: RuntimeClientTarget
  workspace: ActiveChartWorkspaceContext | null
  runId: string | null
  onActionCompleted: () => void
  onOpenRebind: (seatId: string) => void
}) {
  return {
    onJumpSeat: (seat: ChartSeatLiveState) => {
      const rawTarget = seat.openTarget
      const openTarget =
        rawTarget?.kind === 'chat' && !rawTarget.worktreeId && args.workspace?.workspaceId
          ? { ...rawTarget, worktreeId: args.workspace.workspaceId }
          : rawTarget
      void openOrchestrationCrewAgent(
        {
          partyKey: seat.seatId,
          role: 'worker',
          label: seat.role,
          agentKind: seat.agentId,
          status: seat.status,
          ...(openTarget ? { openTarget } : {})
        },
        args.target
      )
    },
    onRebindSeat: (seatId: string) => args.onOpenRebind(seatId),
    onPromoteSeat: (seatId: string) => {
      if (!args.runId) {
        return
      }
      void rpcPromoteChartSeat(args.target, args.runId, seatId).then(() => args.onActionCompleted())
    },
    onResolveGate: (gateId: string, resolution: string) => {
      void rpcResolveDecisionGate(args.target, gateId, resolution).then(() =>
        args.onActionCompleted()
      )
    }
  }
}
