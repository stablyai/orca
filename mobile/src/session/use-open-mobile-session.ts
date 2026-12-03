import { useCallback } from 'react'
import { useOpenHostStackRoute } from '../navigation/use-open-host-stack-route'
import { aimIncomingShare } from '../share/incoming-share'
import {
  mobileSessionRouteTarget,
  mobileSessionScreenPathname,
  type MobileSessionRouteParams
} from './mobile-session-route'

export function useOpenMobileSession(): (params: MobileSessionRouteParams) => void {
  const openHostStackRoute = useOpenHostStackRoute(true)

  return useCallback(
    (params) => {
      // A share from another app goes to the chat the user opens for it.
      aimIncomingShare(mobileSessionScreenPathname(params.hostId, params.worktreeId))
      openHostStackRoute(params.hostId, mobileSessionRouteTarget(params))
    },
    [openHostStackRoute]
  )
}
