import React, { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { hostResourceLevels } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { usageHostTarget } from '../../host-usage/host-usage-active-host'
import { useHostUsage } from '../../host-usage/use-host-usage'
import { HostScopeSelect } from '../../../settings/host-scope/HostScopeSelect'
import { HostResourceBars } from '../../../fleet/FleetHostMetricBars'
import { RESOURCE_ROW_CLS } from '../popover/resource-usage-metrics'
import { resourceFleetPickOptions } from './resource-host-options'
import { fleetWorkerHosts } from './resource-fleet-picks'
import { ResourceFleetUsage } from './ResourceFleetUsage'
import type { ResourceFleetPickView } from './use-resource-fleet-pick'

/** The shown machine's CPU, memory and disk bars as Fleet draws them; on a fleet coordinator, a
 *  picker for its workers and pools and the fleet's usage. A worker shows what its coordinator
 *  last heard from it. */
export function ResourceFleetOverview({
  shownHostId,
  shownLabel,
  view
}: {
  shownHostId: ExecutionHostId
  shownLabel: string
  view: ResourceFleetPickView
}): React.JSX.Element | null {
  const t = useTranslate()
  const { fleet, picks, pick } = view
  // SSH hosts have no status route, so they show no bars.
  const target = useMemo(() => usageHostTarget(shownHostId), [shownHostId])
  const contactKey = useAppStoreKey('runtimeStatusByEnvironmentId', (statuses) => {
    const status = target?.kind === 'environment' ? statuses.get(target.environmentId) : undefined
    return `${status?.connectionGeneration ?? 0}:${status?.hostContactEpoch ?? 0}`
  })
  const reading = useHostUsage(target, contactKey)
  const resources =
    pick?.kind === 'worker'
      ? (pick.host.facts?.resources ?? null)
      : !pick
        ? (reading?.resources ?? null)
        : null
  if (!fleet && !resources) {
    return null
  }
  return (
    <div className="shrink-0 border-b border-border" data-resource-host={pick?.key ?? shownHostId}>
      {fleet ? (
        <div className={cn(RESOURCE_ROW_CLS, 'mx-1 mt-1 hover:bg-transparent')}>
          <HostScopeSelect
            value={pick?.key ?? shownHostId}
            options={resourceFleetPickOptions(t, fleet, picks, shownLabel)}
            onValueChange={view.choosePick}
          />
        </div>
      ) : null}
      {resources ? (
        <div className="px-3 py-1.5" data-resource-host-bars="">
          <HostResourceBars levels={hostResourceLevels(resources)} />
        </div>
      ) : null}
      {fleet ? (
        <ResourceFleetUsage fleet={fleet} workers={fleetWorkerHosts(picks, fleet)} pick={pick} />
      ) : null}
    </div>
  )
}
