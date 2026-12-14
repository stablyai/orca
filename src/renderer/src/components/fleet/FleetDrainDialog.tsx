import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FleetDialogFrame } from './FleetDialogFrame'
import type { FleetActions } from './use-fleet-actions'

type PlanItem = { dispatchId: string; title: string | null; to: string | null; why: string | null }
type Plan = { plan: PlanItem[]; jobs: { jobId: string; command: string }[] }

function readPlan(value: unknown): Plan | null {
  if (typeof value !== 'object' || value === null || !('plan' in value) || !('jobs' in value)) {
    return null
  }
  const { plan, jobs } = value
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fleetHostDrain's dry-run answer from this coordinator; both fields checked as arrays.
  return Array.isArray(plan) && Array.isArray(jobs) ? ({ plan, jobs } as Plan) : null
}

/** Shows what a drain would do (dry run) before it starts. */
export function FleetDrainDialog({
  host,
  target,
  actions,
  hostName
}: {
  host: FleetHost
  target: RuntimeClientTarget
  actions: FleetActions
  hostName: (id: string | null) => string
}): React.JSX.Element {
  const t = useTranslate()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void callRuntimeRpc(target, 'orchestration.fleetHostDrain', {
      host: host.environmentId,
      dryRun: true
    }).then(
      (answer) => live && setPlan(readPlan(answer) ?? { plan: [], jobs: [] }),
      () => live && setPlan({ plan: [], jobs: [] })
    )
    return () => {
      live = false
    }
  }, [host.environmentId, target])
  return (
    <FleetDialogFrame
      title={t('fleet.drainDialog.title', 'Drain {{name}}?', { name: host.name })}
      description={t(
        'fleet.drainDialog.description',
        'No new work goes there. Each worker moves at the end of its current turn; command jobs finish on their own. Undrain to stop.'
      )}
      confirmLabel={t('fleet.drainDialog.confirm', 'Drain')}
      busy={busy || plan === null}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        void actions
          .run('orchestration.fleetHostDrain', { host: host.environmentId })
          .then(() => actions.closeDialog())
      }}
    >
      <ul className="max-h-60 space-y-1 overflow-y-auto text-sm scrollbar-sleek">
        {plan === null ? (
          <li className="text-muted-foreground">
            {t('fleet.drainDialog.planning', 'Reading the plan…')}
          </li>
        ) : plan.plan.length === 0 && plan.jobs.length === 0 ? (
          <li className="text-muted-foreground">
            {t('fleet.drainDialog.empty', 'Nothing runs there now.')}
          </li>
        ) : null}
        {plan?.plan.map((item) => (
          <li key={item.dispatchId} className="truncate">
            {item.title ?? t('components.native-chat.workerDock.worker', 'Worker')}
            {' → '}
            <span className={item.to ? '' : 'text-muted-foreground'}>
              {item.to ? hostName(item.to === 'here' ? null : item.to) : (item.why ?? '')}
            </span>
          </li>
        ))}
        {plan?.jobs.map((job) => (
          <li key={job.jobId} className="truncate text-muted-foreground">
            <span className="font-mono">{job.command}</span>
            {' · '}
            {t('fleet.drainDialog.jobWaits', 'waits for it to end')}
          </li>
        ))}
      </ul>
    </FleetDialogFrame>
  )
}
