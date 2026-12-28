import { useRouter } from 'expo-router'
import { useCallback, useState } from 'react'
import { isAccountComputer, type HomeComputer } from '../account/computers/account-computers'
import type { PhoneComputersState } from '../account/computers/phone-computers'
import { refusesPhone } from '../account/computers/use-renew-refused-computer'
import { computersServiceUrl } from '../account/sign-in-service-url'
import type { HostProfile } from '../host-catalog/host-profile'
import { useRpcClientContext } from '../transport/connection/client-context'
import { useForceReconnect } from '../transport/connection/host-client-hooks'
import type { ForceReconnect } from '../transport/connection/rpc-client-context-contract'

/** Reconnect. A computer from the sign-in that refuses the phone would refuse again, so it is paired anew. */
export function useHomeReconnect(
  hosts: readonly Pick<HostProfile, 'id' | 'openedBy' | 'publicKeyB64'>[]
): ForceReconnect {
  const router = useRouter()
  const clients = useRpcClientContext()
  const forceReconnect = useForceReconnect()
  const reconnect = useCallback(
    async (hostId: string) => {
      const host = hosts.find((one) => one.id === hostId)
      if (computersServiceUrl && host?.openedBy && refusesPhone(clients, hostId)) {
        router.push({
          pathname: '/open-computer',
          params: { key: host.publicKeyB64, renew: '1' }
        })
      } else {
        await forceReconnect?.(hostId)
      }
    },
    [clients, forceReconnect, hosts, router]
  )
  return forceReconnect && reconnect
}

/** The computer that "Remove computer?" asks about; none once it turns out to be on the account. */
export function useRemoveQuestion(account: PhoneComputersState) {
  const [host, setHost] = useState<HomeComputer | HostProfile | null>(null)
  if (host && isAccountComputer(host, account)) {
    setHost(null)
  }
  return [host, setHost] as const
}
