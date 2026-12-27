import type { HostStackRouteTarget } from '../../navigation/host-stack-navigation'

export function mobileHostEditRouteTarget(hostId: string): HostStackRouteTarget {
  return {
    name: '[hostId]/edit',
    params: { hostId }
  }
}
