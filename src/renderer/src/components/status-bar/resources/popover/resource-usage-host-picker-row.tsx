import React, { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { hostResourceLevels } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { usageHostTarget } from '../../host-usage/host-usage-active-host'
import { useHostUsage } from '../../host-usage/use-host-usage'
import { HostScopeSelect } from '../../../settings/host-scope/HostScopeSelect'
import type { ResourceHostGroup } from '../workspace-attribution/resource-host-groups'
import type { ResourceFleet } from '../fleet/use-resource-fleets'
import {
  isFleetPickKey,
  type ResourceFleetPick,
  type ResourceHostKey
} from '../fleet/resource-fleet-picks'
import { localHostLabel, resourceHostOptions } from '../fleet/resource-host-options'
import { HostResourceBars } from '../../../fleet/FleetHostMetricBars'
import { RESOURCE_ROW_CLS } from './resource-usage-metrics'

/** The host picker above the Resources list, the same one Settings and Fleet use, with the
 *  CPU, memory and disk bars of the picked host as Fleet draws them; a fleet worker shows what
 *  its coordinator last heard from it. */
export function ResourceHostPickerRow({
  groups,
  fleets,
  picks,
  pick,
  selectedHostId,
  onChoose
}: {
  groups: readonly ResourceHostGroup[]
  fleets: readonly ResourceFleet[]
  picks: readonly ResourceFleetPick[]
  pick: ResourceFleetPick | null
  selectedHostId: ResourceHostKey
  onChoose: (hostId: ResourceHostKey) => void
}): React.JSX.Element {
  const t = useTranslate()
  // SSH hosts have no status route, so they show their name only.
  const target = useMemo(
    () => (isFleetPickKey(selectedHostId) ? null : usageHostTarget(selectedHostId)),
    [selectedHostId]
  )
  const contactKey = useAppStore((s) => {
    const status =
      target?.kind === 'environment'
        ? s.runtimeStatusByEnvironmentId.get(target.environmentId)
        : undefined
    return `${status?.connectionGeneration ?? 0}:${status?.hostContactEpoch ?? 0}`
  })
  const reading = useHostUsage(target, contactKey)
  const localLabel = localHostLabel(t)
  const options = resourceHostOptions({ t, groups, fleets, picks, localLabel })
  const resources =
    pick?.kind === 'worker'
      ? (pick.host.facts?.resources ?? null)
      : !pick
        ? (reading?.resources ?? null)
        : null
  return (
    <div data-resource-host={selectedHostId}>
      <div className={cn(RESOURCE_ROW_CLS, 'hover:bg-transparent')}>
        <HostScopeSelect
          value={selectedHostId}
          options={options}
          onValueChange={(value) =>
            onChoose(
              isFleetPickKey(value)
                ? value
                : (canonicalExecutionHostId(value) ?? LOCAL_EXECUTION_HOST_ID)
            )
          }
        />
      </div>
      {resources ? (
        <div className="px-2 pb-1.5" data-resource-host-bars="">
          <HostResourceBars levels={hostResourceLevels(resources)} />
        </div>
      ) : null}
    </div>
  )
}
