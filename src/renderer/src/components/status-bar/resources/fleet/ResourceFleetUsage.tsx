import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../../../shared/orchestration/hosts/host-resources-contract'
import { fleetUsageTotals } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-usage-totals'
import {
  fleetPoolMembersText,
  fleetPoolRequested
} from '../../../../../../shared/orchestration/fleet-dashboard/fleet-pool-members'
import type { FleetHost } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { ResourceFleetPick } from './resource-fleet-picks'

function UsageLine({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

function useTotalsLines(members: readonly FleetHost[]): { label: string; value: string }[] {
  const t = useTranslate()
  const totals = fleetUsageTotals(members)
  return [
    {
      label: t('resourceManager.fleet.hosts', 'Hosts'),
      value: t(
        'resourceManager.fleet.hostsValue',
        '{{busy}} busy · {{idle}} idle · {{workers}} workers',
        {
          busy: totals.busy,
          idle: totals.idle,
          workers: totals.workers
        }
      )
    },
    {
      label: t('statusBar.hostUsage.ramLabel', 'Memory'),
      value: t('statusBar.hostUsage.ramDetail', '{{used}} of {{total}} used', {
        used: formatMib(totals.ramUsedMib),
        total: formatMib(totals.ramTotalMib)
      })
    },
    {
      label: t('resourceManager.fleet.cpu', 'CPU'),
      value:
        totals.cpuPercent === null
          ? t('resourceManager.fleet.cpuCount', '{{n}} CPUs', { n: totals.cpuCount })
          : t('resourceManager.fleet.cpuValue', '{{value}}% of {{n}} CPUs', {
              value: totals.cpuPercent,
              n: totals.cpuCount
            })
    }
  ]
}

/** The picked fleet's usage across its workers, then the picked pool's or pod's own lines. */
export function ResourceFleetUsage({
  coordinatorLabel,
  workers,
  pick
}: {
  coordinatorLabel: string
  workers: readonly FleetHost[]
  pick: ResourceFleetPick | null
}): React.JSX.Element {
  const t = useTranslate()
  const fleetLines = useTotalsLines(workers)
  const poolLines = useTotalsLines(pick?.kind === 'pool' ? pick.members : [])
  return (
    <div
      className="flex flex-col gap-1.5 border-b border-border px-3 py-2 text-2xs"
      data-resource-fleet-usage=""
    >
      <section>
        <h4 className="mb-0.5 font-medium text-foreground">
          {t('resourceManager.fleet.title', 'Fleet usage · {{name}}', { name: coordinatorLabel })}
        </h4>
        <dl className="flex flex-col gap-0.5">
          {fleetLines.map((line) => (
            <UsageLine key={line.label} {...line} />
          ))}
        </dl>
      </section>
      {pick?.kind === 'pool' ? (
        <section>
          <h4 className="mb-0.5 font-medium text-foreground">
            {t('fleet.pool.title', 'Pool {{name}}', { name: pick.name })}
          </h4>
          <dl className="flex flex-col gap-0.5">
            <UsageLine
              label={t('resourceManager.fleet.members', 'Members')}
              value={
                pick.pool
                  ? fleetPoolMembersText(t, pick.pool, pick.members)
                  : t('statusBar.hostUsage.poolMembers', '{{n}} members', {
                      n: pick.members.length
                    })
              }
            />
            {pick.pool ? (
              <UsageLine
                label={t('resourceManager.fleet.requested', 'Requested')}
                value={(() => {
                  const asked = fleetPoolRequested(pick.pool)
                  return t('resourceManager.fleet.requestedValue', '{{cpu}} CPUs · {{memory}}', {
                    cpu: asked.cpu,
                    memory: formatMib(asked.memoryMib)
                  })
                })()}
              />
            ) : null}
            {poolLines.slice(1).map((line) => (
              <UsageLine key={line.label} {...line} />
            ))}
          </dl>
        </section>
      ) : null}
      {pick?.kind === 'worker' && pick.host.workers.length > 0 ? (
        <dl className="flex flex-col gap-0.5">
          <UsageLine
            label={t('resourceManager.fleet.runs', 'Runs')}
            value={pick.host.workers
              .map(
                (w) => w.title ?? w.agent ?? t('components.native-chat.workerDock.worker', 'Worker')
              )
              .join(', ')}
          />
        </dl>
      ) : null}
    </div>
  )
}
