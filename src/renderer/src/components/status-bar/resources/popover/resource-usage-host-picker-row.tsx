import React, { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { formatMib } from '../../../../../../shared/orchestration/hosts/host-resources-contract'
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
import { hostUsageShort, localHostLabel, resourceHostOptions } from '../fleet/resource-host-options'
import { RESOURCE_ROW_CLS } from './resource-usage-metrics'

/** The host picker above the Resources list, the same one Settings and Fleet use, with the CPU and
 *  memory the status bar reads for the picked host; a fleet worker shows what its coordinator
 *  last heard from it. */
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
  const workerResources = pick?.kind === 'worker' ? (pick.host.facts?.resources ?? null) : null
  const usage = workerResources
    ? [
        hostUsageShort(t, workerResources),
        workerResources.diskFreeMib === null
          ? null
          : t('statusBar.hostUsage.diskShort', '{{value}} free', {
              value: formatMib(workerResources.diskFreeMib)
            })
      ]
        .filter((part) => part !== null)
        .join(' · ')
    : reading && !pick
      ? hostUsageShort(t, reading.resources)
      : null
  return (
    <div
      className={cn(RESOURCE_ROW_CLS, 'hover:bg-transparent')}
      data-resource-host={selectedHostId}
    >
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
      <span className="min-w-0 flex-1" />
      {usage && (
        <span className="min-w-0 truncate text-2xs tabular-nums text-muted-foreground">
          {usage}
        </span>
      )}
    </div>
  )
}
