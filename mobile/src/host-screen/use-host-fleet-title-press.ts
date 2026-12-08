import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { HostScreenController } from './use-host-screen-controller'

/** Tapping the host's name opens its Fleet on the Hosts tab; undefined (no tap) while the host
 *  doesn't advertise its fleet or isn't connected. */
export function useHostFleetTitlePress(controller: HostScreenController): (() => void) | undefined {
  const fleet = useRouteCapability(FLEET_DASHBOARD_RUNTIME_CAPABILITY)
  if (!fleet || controller.connState !== 'connected') {
    return undefined
  }
  const { actions, hostId } = controller
  return () => actions.navigateFromHostList(`/h/${encodeURIComponent(hostId)}/fleet?tab=hosts`)
}
