import { Boxes } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchableSelectOption } from '../../../settings/form-controls/SettingsSearchableSelect'
import {
  getCurrentLocalPlatform,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { HostResources } from '../../../../../../shared/orchestration/hosts/host-resources-contract'
import {
  formatHostRamShort,
  hostCpuLoadPercent
} from '../../../../../../shared/orchestration/hosts/host-usage-numbers'
import { FLEET_STATE_DOT } from '../../../fleet/FleetWorkerRow'
import type { ResourceHostGroup } from '../workspace-attribution/resource-host-groups'
import type { ResourceFleet } from './use-resource-fleets'
import {
  fleetCoordinatorHostId,
  isFleetPickKey,
  type ResourceFleetPick
} from './resource-fleet-picks'

/** "CPU 34% · 9.1/16 GiB", as the picker row shows the picked host. */
export function hostUsageShort(t: Translate, res: HostResources): string {
  const cpu = hostCpuLoadPercent(res)
  return [
    cpu === null ? null : t('statusBar.hostUsage.cpuShort', 'CPU {{value}}%', { value: cpu }),
    formatHostRamShort(res)
  ]
    .filter((part) => part !== null)
    .join(' · ')
}

/** This computer as the Resources picker names it. */
export function localHostLabel(t: Translate): string {
  return getCurrentLocalPlatform() === 'darwin'
    ? t('resourceManager.host.thisMac', 'This Mac')
    : t('statusBar.hostUsage.thisComputer', 'This computer')
}

export function coordinatorLabel(fleet: ResourceFleet, localLabel: string): string {
  return fleet.ref.label ?? localLabel
}

function pickOption(t: Translate, pick: ResourceFleetPick): SettingsSearchableSelectOption {
  const coordinator = pick.fleet.ref.label ?? ''
  if (pick.kind === 'pool') {
    return {
      value: pick.key,
      label: t('fleet.pool.title', 'Pool {{name}}', { name: pick.name }),
      keywords: [pick.name, coordinator],
      icon: <Boxes className="ml-2 size-3 shrink-0 text-muted-foreground" aria-hidden />
    }
  }
  const res = pick.host.facts?.resources ?? null
  return {
    value: pick.key,
    label: pick.host.name,
    keywords: [
      pick.host.name,
      pick.host.environmentId,
      coordinator,
      ...(pick.pool ? [pick.pool] : [])
    ],
    icon: (
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          pick.pool ? 'ml-5' : 'ml-2',
          FLEET_STATE_DOT[pick.host.leaseState ?? ''] ?? 'bg-muted-foreground/50'
        )}
        aria-hidden
      />
    ),
    ...(res ? { detail: hostUsageShort(t, res) } : {})
  }
}

/** The picker's hosts: each host with workspaces or a fleet, a fleet's workers and pools right
 *  after their coordinator. */
export function resourceHostOptions({
  t,
  groups,
  fleets,
  picks,
  localLabel
}: {
  t: Translate
  groups: readonly ResourceHostGroup[]
  fleets: readonly ResourceFleet[]
  picks: readonly ResourceFleetPick[]
  localLabel: string
}): SettingsSearchableSelectOption[] {
  const entries: { id: ExecutionHostId; label: string }[] = groups.flatMap((group) =>
    isFleetPickKey(group.hostId)
      ? []
      : [
          {
            id: group.hostId,
            label: group.hostId === LOCAL_EXECUTION_HOST_ID ? localLabel : group.label
          }
        ]
  )
  for (const fleet of fleets) {
    const id = fleetCoordinatorHostId(fleet)
    if (!entries.some((entry) => entry.id === id)) {
      entries.push({ id, label: coordinatorLabel(fleet, localLabel) })
    }
  }
  return entries.flatMap((entry) => [
    { value: entry.id, label: entry.label, keywords: [entry.id] },
    ...picks
      .filter((pick) => pick.coordinatorHostId === entry.id)
      .map((pick) => pickOption(t, pick))
  ])
}
