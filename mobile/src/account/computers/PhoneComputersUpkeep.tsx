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
      phoneComputers.start((hostId) => {
        // At once; the rest first tries to tell the computer.
        forgetHostClient(hostId)
        return removeHostAndCloseClient(hostId, forgetHostClient, queryClient)
      }),
    [forgetHostClient, queryClient]
  )
  return null
}
