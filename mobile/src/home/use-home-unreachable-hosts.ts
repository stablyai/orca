import { useMemo } from 'react'
import { useRpcClientContext } from '../transport/connection/client-context'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  homeHostAvailability,
  type HomeHostConnectionInputs
} from './home-host-connection-projection'

export function useHomeUnreachableHosts(
  hosts: readonly { id: string; name: string; endpoint: string }[],
  inputs: HomeHostConnectionInputs,
  now: number
) {
  const t = useMobileTranslation()
  const { isUserDisconnected } = useRpcClientContext()
  const { autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates } =
    inputs
  // Keyed by its members, so a retry that moves no desktop in or out keeps Home's rows as they are.
  const { unreachableKey, onDemandKey, onDemand } = useMemo(
    () =>
      homeHostAvailability(
        hosts,
        { autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates },
        now,
        t,
        isUserDisconnected
      ),
    [
      hosts,
      autoConnectHostIds,
      hostAttempts,
      hostConnections,
      hostLastConnected,
      hostStates,
      now,
      t,
      isUserDisconnected
    ]
  )
  const unreachableHosts = useMemo(
    () => new Set(unreachableKey ? unreachableKey.split('\n') : []),
    [unreachableKey]
  )
  const onDemandHosts = useKeptByKey(onDemandKey, onDemand)
  return { unreachableHosts, onDemandHosts }
}
