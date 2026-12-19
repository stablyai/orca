import { Boxes } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchableSelectOption } from '../../../settings/form-controls/SettingsSearchableSelect'
import { getCurrentLocalPlatform } from '../../../../../../shared/execution-host/execution-host'
import type { HostResources } from '../../../../../../shared/orchestration/hosts/host-resources-contract'
import {
  formatHostRamShort,
  hostCpuLoadPercent
} from '../../../../../../shared/orchestration/hosts/host-usage-numbers'
import { FLEET_STATE_DOT } from '../../../fleet/FleetWorkerRow'
import type { ResourceFleet } from './use-resource-fleets'
import { fleetCoordinatorHostId, type ResourceFleetPick } from './resource-fleet-picks'

/** "CPU 34% · 9.1/16 GiB", as the picker lists each host. */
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

/** The fleet picker's choices: its coordinator (the shown machine), then each worker and pool. */
export function resourceFleetPickOptions(
  t: Translate,
  fleet: ResourceFleet,
  picks: readonly ResourceFleetPick[],
  coordinatorLabelText: string
): SettingsSearchableSelectOption[] {
  const id = fleetCoordinatorHostId(fleet)
  return [
    { value: id, label: coordinatorLabelText, keywords: [id] },
    ...picks.map((pick) => pickOption(t, pick))
  ]
}
