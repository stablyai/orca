import { useQueryClient } from '@tanstack/react-query'
import { useGlobalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import { leaveHostRoute } from '../../host-route-exit'
import { useForgetHostClient } from '../../transport/connection/host-client-hooks'
import { computersServiceUrl } from '../sign-in-service-url'
import { phoneComputers } from './phone-computers'

// Nothing to follow while sign-in is off.
const useShownPage: () => { hostId?: string } = computersServiceUrl
  ? useGlobalSearchParams
  : () => ({})

/** Takes off the phone what sign-ins that are over have left there. Draws nothing. */
export function PhoneComputersUpkeep() {
  const queryClient = useQueryClient()
  const forgetHostClient = useForgetHostClient()
  const router = useRouter()
  const shown = useRef<string | undefined>(undefined)
  const { hostId: shownHostId } = useShownPage()
  useEffect(() => {
    shown.current = shownHostId
  }, [shownHostId])
  useEffect(
    () =>
      phoneComputers.start((hostId) => {
        if (shown.current === hostId) {
          leaveHostRoute(router)
        }
        // The computer is told over its connection, which then closes even if the removal fails.
        return removeHostAndCloseClient(hostId, forgetHostClient, queryClient).finally(() =>
          forgetHostClient(hostId)
        )
      }),
    [forgetHostClient, queryClient, router]
  )
  return null
}
