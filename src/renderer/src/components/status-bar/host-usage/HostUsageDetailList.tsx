import { useTranslate } from '@/i18n/use-translate'
import {
  formatMib,
  type HostResources
} from '../../../../../shared/orchestration/hosts/host-resources-contract'
import { hostRamUsedMib } from '../../../../../shared/orchestration/hosts/host-usage-numbers'
import type { FleetHostAgents } from '../../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'

function DetailRow({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

/** The host usage popover's rows: capacity, then its agents as the Fleet row counts them. */
export function HostUsageDetailList({
  resources: res,
  cpuPercent,
  agents,
  startedToday
}: {
  resources: HostResources
  cpuPercent: number | null
  /** null while the host's agents are not read yet or not readable. */
  agents: FleetHostAgents | null
  startedToday: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <dl className="flex flex-col gap-1 px-3 py-2 text-[11px]">
      <DetailRow label={t('statusBar.hostUsage.cpuLabel', 'CPUs')} value={String(res.cpuCount)} />
      {res.load1 !== null ? (
        <DetailRow
          label={t('statusBar.hostUsage.loadLabel', 'Load (1 min)')}
          value={`${res.load1.toFixed(2)} · ${cpuPercent ?? 0}%`}
        />
      ) : null}
      <DetailRow
        label={t('statusBar.hostUsage.ramLabel', 'Memory')}
        value={t('statusBar.hostUsage.ramDetail', '{{used}} of {{total}} used', {
          used: formatMib(hostRamUsedMib(res)),
          total: formatMib(res.ramTotalMib)
        })}
      />
      {res.diskFreeMib !== null ? (
        <DetailRow
          label={t('statusBar.hostUsage.diskLabel', 'Disk free')}
          value={formatMib(res.diskFreeMib)}
        />
      ) : null}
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
  )
}
