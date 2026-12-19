import type { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** A host's lease state in its tone: live green, suspect amber, lost red, the rest muted. */
export function fleetStateColor(
  colors: ReturnType<typeof useMobileColors>,
  host: Pick<FleetHost, 'leaseState'>
): string {
  switch (host.leaseState) {
    case 'live':
      return colors.statusGreen
    case 'suspect':
      return colors.statusAmber
    case 'lost':
      return colors.statusRed
    case 'away':
    case 'left':
    case null:
      return colors.textSecondary
  }
}
