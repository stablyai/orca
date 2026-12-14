import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../../../shared/orchestration/hosts/host-resources-contract'
import { fleetUsageTotals } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-usage-totals'
import {
  fleetPoolMembersText,
  fleetPoolRequested
} from '../../../../../../shared/orchestration/fleet-dashboard/fleet-pool-members'
import type { FleetHost } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { ResourceFleetPick } from './resource-fleet-picks'
import type { ResourceFleet } from './use-resource-fleets'
import { coordinatorLabel, localHostLabel } from './resource-host-options'
import type { FleetHistoryScope } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-history-summary'
import { COORDINATOR_HOST_ID } from '../../../../../../shared/orchestration/hosts/host-registry-contract'
import { HostResourceBars } from '../../../fleet/FleetHostMetricBars'
import { FleetScopeActivityStrip } from '../../../fleet/FleetActivityStrip'
import { useFleetHistory } from '../../../fleet/use-fleet-history'

function UsageLine({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

function HostsLine({ members }: { members: readonly FleetHost[] }): React.JSX.Element {
  const t = useTranslate()
  const totals = fleetUsageTotals(members)
  return (
    <UsageLine
      label={t('resourceManager.fleet.hosts', 'Hosts')}
      value={t(
        'resourceManager.fleet.hostsValue',
        '{{busy}} busy · {{idle}} idle · {{workers}} workers',
        { busy: totals.busy, idle: totals.idle, workers: totals.workers }
      )}
    />
  )
}

function pickHistoryScope(pick: ResourceFleetPick | null): FleetHistoryScope {
  return pick?.kind === 'worker'
    ? { kind: 'host', environmentId: pick.host.environmentId }
    : pick?.kind === 'pool'
      ? { kind: 'pool', pool: pick.name }
      : { kind: 'host', environmentId: COORDINATOR_HOST_ID }
}

/** The picked fleet's usage across its workers as bars, then the picked pool's or pod's own
 *  lines, then the picked host's (or pool's) work history strip. */
export function ResourceFleetUsage({
  fleet,
  workers,
  pick
}: {
  fleet: ResourceFleet
  workers: readonly FleetHost[]
  pick: ResourceFleetPick | null
}): React.JSX.Element {
  const t = useTranslate()
  const fleetLabel = coordinatorLabel(fleet, localHostLabel(t))
  const { history } = useFleetHistory(fleet.ref.target, fleet.snapshot.at, true)
  return (
    <div
      className="flex flex-col gap-1.5 border-b border-border px-3 py-2 text-2xs"
      data-resource-fleet-usage=""
    >
      <section>
        <h4 className="mb-0.5 font-medium text-foreground">
          {t('resourceManager.fleet.title', 'Fleet usage · {{name}}', { name: fleetLabel })}
        </h4>
        <dl className="mb-1 flex flex-col gap-0.5">
          <HostsLine members={workers} />
        </dl>
        <HostResourceBars levels={fleetUsageTotals(workers).resources} />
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
          </dl>
          <div className="mt-1">
            <HostResourceBars levels={fleetUsageTotals(pick.members).resources} />
          </div>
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
      {history ? (
        <section data-resource-fleet-history="">
          <h4 className="mb-0.5 font-medium text-foreground">
            {t('fleet.history.title', 'History')}
          </h4>
          <FleetScopeActivityStrip history={history} scope={pickHistoryScope(pick)} />
        </section>
      ) : null}
    </div>
  )
}
