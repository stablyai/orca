import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  FleetDrainWorkerState,
  FleetHost
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { FleetTranslate } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { queuedMoveText } from '../../../../shared/orchestration/fleet-dashboard/fleet-queued-move'
import {
  fleetContinueOnLabel,
  fleetWorkerAccountText,
  fleetWorkerStateText
} from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-text'
import type { FleetActions } from './use-fleet-actions'
import { FleetWorkerTransfers } from './FleetWorkerTransfers'
import { FleetDisclosure } from './FleetDisclosure'

function drainStateLabel(t: FleetTranslate, state: FleetDrainWorkerState): string {
  switch (state) {
    case 'waiting_for_turn':
      return t('fleet.drain.waiting', 'waiting for its turn to end')
    case 'moving':
      return t('fleet.drain.moving', 'moving')
    case 'moved':
      return t('fleet.drain.moved', 'moved')
    case 'failed':
      return t('fleet.drain.failed', 'not moved')
  }
}

function runtimeText(t: FleetTranslate, startedAt: string | null, nowMs: number): string {
  if (!startedAt) {
    return t('fleet.notAvailable', 'not available')
  }
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(startedAt)) / 60_000))
  return minutes < 60
    ? t('fleet.worker.minutes', '{{n}} min', { n: minutes })
    : t('fleet.worker.hours', '{{n}} h', { n: Math.round(minutes / 60) })
}

/** A host's workers behind one "Placed workers (n)" row, its command jobs, and the drain's
 *  progress when one runs. */
export function FleetHostWorkers({
  host,
  actions,
  nowMs,
  expansionKey
}: {
  host: FleetHost
  actions: FleetActions
  nowMs: number
  /** Names the host under its coordinator, so its placed-workers row stays open while the app runs. */
  expansionKey: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [shownTransfers, setShownTransfers] = useState<string | null>(null)
  const drain = new Map(host.drain?.workers.map((w) => [w.dispatchId, w]) ?? [])
  const movedAway = host.drain?.workers.filter((w) => w.state === 'moved').length ?? 0
  if (host.workers.length === 0 && host.jobs.length === 0 && !host.drain) {
    return null
  }
  return (
    <div className="mt-3 border-t border-border pt-2">
      {host.drain ? (
        <p className="mb-1.5 text-xs text-muted-foreground">
          {host.workers.length === 0 && host.jobs.length === 0
            ? t('fleet.drain.done', 'Drained: no workers or jobs left')
            : t(
                'fleet.drain.progress',
                'Draining: {{moved}} of {{total}} workers moved, {{jobs}} jobs running',
                {
                  moved: movedAway,
                  total: host.drain.workers.length,
                  jobs: host.jobs.length
                }
              )}
        </p>
      ) : null}
      {host.workers.length > 0 ? (
        <FleetDisclosure
          expansionKey={`${expansionKey}:placed`}
          title={t('fleet.agents.placed', 'Placed workers ({{n}})', { n: host.workers.length })}
          flush
          forceOpen={
            Boolean(host.drain) ||
            host.workers.some((w) => w.queuedMove?.warning || w.account?.continueOn)
          }
        >
          <ul className="space-y-1">
            {host.workers.map((worker) => {
              const step = drain.get(worker.dispatchId)
              const continueOn = worker.account?.continueOn
              return (
                <li key={worker.dispatchId} className="text-xs">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {worker.title ?? t('components.native-chat.workerDock.worker', 'Worker')}
                      <span className="text-muted-foreground">
                        {' · '}
                        {fleetWorkerStateText(t, worker)}
                        {' · '}
                        {runtimeText(t, worker.startedAt, nowMs)}
                        {step ? ` · ${drainStateLabel(t, step.state)}` : ''}
                        {step?.reason ? ` (${step.reason})` : ''}
                      </span>
                    </span>
                    {worker.account ? (
                      <Badge
                        variant={
                          worker.account.offSelected || worker.account.limitedUntil !== undefined
                            ? 'warning'
                            : 'secondary'
                        }
                        className="shrink-0"
                      >
                        {fleetWorkerAccountText(t, worker.account)}
                      </Badge>
                    ) : null}
                    {continueOn?.accountId ? (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => actions.continueOn(worker, continueOn.accountId ?? '')}
                      >
                        {fleetContinueOnLabel(t, continueOn)}
                      </Button>
                    ) : null}
                    {worker.queuedMove ? (
                      <Badge variant="secondary" className="shrink-0">
                        {queuedMoveText(t, worker.queuedMove)}
                      </Badge>
                    ) : null}
                    <Button variant="ghost" size="xs" onClick={() => actions.openWorker(worker)}>
                      {t('fleet.action.open', 'Open')}
                    </Button>
                    {worker.queuedMove && !worker.queuedMove.startedAt ? (
                      <Button variant="ghost" size="xs" onClick={() => actions.cancelMove(worker)}>
                        {t('fleet.queuedMove.cancel', 'Cancel move')}
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="xs" onClick={() => actions.askMove(host, worker)}>
                      {t('fleet.action.move', 'Move…')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      aria-expanded={shownTransfers === worker.dispatchId}
                      onClick={() =>
                        setShownTransfers((v) =>
                          v === worker.dispatchId ? null : worker.dispatchId
                        )
                      }
                    >
                      {t('fleet.action.shared', 'Shared')}
                    </Button>
                  </div>
                  {shownTransfers === worker.dispatchId ? (
                    <FleetWorkerTransfers dispatchId={worker.dispatchId} actions={actions} />
                  ) : null}
                  {worker.queuedMove?.warning ? (
                    <p className="mt-0.5 truncate text-status-warning-text">
                      {t('fleet.queuedMove.warning', 'It may not run then: {{reason}}', {
                        reason: worker.queuedMove.warning
                      })}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </FleetDisclosure>
      ) : null}
      {host.jobs.length > 0 ? (
        <ul className="mt-1 space-y-1">
          {host.jobs.map((job) => (
            <li key={job.jobId} className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate font-mono">{job.command}</span>
              <span>
                {job.seeding
                  ? t('fleet.job.seeding', 'job cloning {{repo}}', { repo: job.seeding })
                  : t('fleet.job.state', 'job {{state}}', { state: job.state })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
