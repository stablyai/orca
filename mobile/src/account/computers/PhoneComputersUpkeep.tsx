import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import { useForgetHostClient } from '../../transport/connection/host-client-hooks'
import { phoneComputers } from './phone-computers'

/** Takes off the phone what sign-ins that are over have left there. Draws nothing. */
export function PhoneComputersUpkeep() {
  const queryClient = useQueryClient()
  const forgetHostClient = useForgetHostClient()
  useEffect(
    () =>
      phoneComputers.start((hostId) =>
        // The computer is told over its connection, which then closes even if the removal fails.
        removeHostAndCloseClient(hostId, forgetHostClient, queryClient).finally(() =>
          forgetHostClient(hostId)
        )
      ),
    [forgetHostClient, queryClient]
  )
  return null
}
