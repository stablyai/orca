import { useTranslate } from '@/i18n/use-translate'
import type { HostResources } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import type { FleetHostAgents } from '../../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'
import type { FleetHistory } from '../../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { hostResourceLevels } from '../../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { COORDINATOR_HOST_ID } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import { HostResourceBars } from '../../fleet/FleetHostMetricBars'
import { FleetScopeActivityStrip } from '../../fleet/FleetActivityStrip'

function DetailRow({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

/** The host usage popover's top: its resource bars and work history as the Fleet page draws them,
 *  then its agents as the Fleet row counts them. */
export function HostUsageDetailList({
  resources,
  history,
  agents,
  startedToday
}: {
  resources: HostResources
  /** The fleet history of the coordinator this host is; null when it coordinates none. */
  history: FleetHistory | null
  /** null while the host's agents are not read yet or not readable. */
  agents: FleetHostAgents | null
  startedToday: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-2 px-3 py-2 text-[11px]">
      <HostResourceBars levels={hostResourceLevels(resources)} />
      {history ? (
        <FleetScopeActivityStrip
          history={history}
          scope={{ kind: 'host', environmentId: COORDINATOR_HOST_ID }}
        />
      ) : null}
      <dl className="flex flex-col gap-1">
        <DetailRow
          label={t('statusBar.hostUsage.agentsLabel', 'Agents running')}
          value={agents ? String(agents.working) : '–'}
        />
        {agents && agents.waiting > 0 ? (
          <DetailRow
            label={t('statusBar.hostUsage.agentsWaitingLabel', 'Agents waiting')}
            value={String(agents.waiting)}
          />
        ) : null}
        <DetailRow
          label={t('statusBar.hostUsage.agentsIdleLabel', 'Agents idle')}
          value={agents ? String(agents.idle) : '–'}
        />
        <DetailRow
          label={t('statusBar.hostUsage.agentsStartedTodayLabel', 'Agents started today')}
          value={String(startedToday)}
        />
      </dl>
    </div>
  )
}
