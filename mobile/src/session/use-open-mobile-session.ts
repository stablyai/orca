import { useCallback } from 'react'
import type { HostStackNavigationOptions } from '../navigation/host-stack-navigation'
import { useOpenHostStackRoute } from '../navigation/use-open-host-stack-route'
import { mobileSessionRouteTarget, type MobileSessionRouteParams } from './mobile-session-route'

export function useOpenMobileSession(): (
  params: MobileSessionRouteParams,
  options?: HostStackNavigationOptions
) => Promise<boolean> {
  const openHostStackRoute = useOpenHostStackRoute(true)

  return useCallback(
    (params, options) =>
      openHostStackRoute(params.hostId, mobileSessionRouteTarget(params), options),
    [openHostStackRoute]
  )
}
