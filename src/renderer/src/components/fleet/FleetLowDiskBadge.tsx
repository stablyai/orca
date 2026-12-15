import { useAppStoreFields } from '@/store/use-app-store-keys'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { isLowDisk } from '../../../../shared/workspace-disk-space/space-reclaim-classify'
import { openSpaceReclaim } from '../status-bar/workspace-storage/reclaim/space-reclaim-open-store'

/** "Low disk" on a host row; opens Space on it when this window can reach that host. */
export function FleetLowDiskBadge({
  host,
  isSelfThisComputer
}: {
  host: FleetHost
  /** The row is this computer itself, not a paired coordinator's own row. */
  isSelfThisComputer: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const res = host.facts?.resources ?? null
  const paired = useAppStoreFields(['runtimeEnvironments'], (s) =>
    s.runtimeEnvironments.some((env) => env.id === host.environmentId)
  )
  if (!res || !isLowDisk(res.diskFreeMib, res.diskTotalMib)) {
    return null
  }
  const spaceHostId: ExecutionHostId | null =
    host.environmentId === LOCAL_EXECUTION_HOST_ID
      ? isSelfThisComputer
        ? LOCAL_EXECUTION_HOST_ID
        : null
      : paired
        ? toRuntimeExecutionHostId(host.environmentId)
        : null
  const label = t('fleet.host.lowDisk', 'Low disk')
  if (!spaceHostId) {
    return <Badge variant="destructive">{label}</Badge>
  }
  return (
    <Badge variant="destructive" asChild>
      <button
        type="button"
        className="cursor-pointer"
        data-fleet-low-disk=""
        aria-label={t('fleet.host.lowDiskOpen', 'Low disk on {{host}}: open Space', {
          host: host.name
        })}
        onClick={() => openSpaceReclaim(spaceHostId)}
      >
        {label}
      </button>
    </Badge>
  )
}
