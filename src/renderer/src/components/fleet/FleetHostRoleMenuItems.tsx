import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { FleetActions } from './use-fleet-actions'

/** A host the owner made a worker can stop being one; one that is leaving can be kept. */
export function FleetHostRoleMenuItems({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element | null {
  const t = useTranslate()
  if (host.workerVia === 'owner' && host.fleetRole === 'worker') {
    return (
      <DropdownMenuItem onSelect={() => actions.askStopWorker(host)}>
        {t('fleet.role.stop', 'Stop using as worker…')}
      </DropdownMenuItem>
    )
  }
  return host.fleetRole === 'stopping' ? (
    <DropdownMenuItem onSelect={() => actions.askUseAsWorker(host)}>
      {t('fleet.role.keep', 'Keep as fleet worker…')}
    </DropdownMenuItem>
  ) : null
}
