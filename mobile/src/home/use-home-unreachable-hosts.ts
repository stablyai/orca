import { useMemo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  homeOnDemandHostIds,
  homeUnreachableHostIds,
  type HomeHostConnectionInputs
} from './home-host-connection-projection'

const NO_ON_DEMAND: ReadonlyMap<string, string> = new Map()

export function useHomeUnreachableHosts(
  hosts: readonly { id: string; name: string; endpoint: string }[],
  inputs: HomeHostConnectionInputs,
  now: number
) {
  const t = useMobileTranslation()
  const { autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates } =
    inputs
  // Keyed by its members, so a retry that moves no desktop in or out keeps Home's rows as they are.
  const unreachableKey = useMemo(
    () =>
      homeUnreachableHostIds(
        hosts,
        { autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates },
        now,
        t
      ).join('\n'),
    [
      hosts,
      autoConnectHostIds,
      hostAttempts,
      hostConnections,
      hostLastConnected,
      hostStates,
      now,
      t
    ]
  )
  const unreachableHosts = useMemo(
    () => new Set(unreachableKey ? unreachableKey.split('\n') : []),
    [unreachableKey]
  )
  // A retry on another computer must not invalidate the tap handler on every bot row.
  const onDemandKey = useMemo(
    () =>
      homeOnDemandHostIds(hosts, {
        autoConnectHostIds,
        hostAttempts,
        hostConnections,
        hostLastConnected,
        hostStates
      }).join('\n'),
    [hosts, autoConnectHostIds, hostAttempts, hostConnections, hostLastConnected, hostStates]
  )
  const onDemandHosts = useMemo(() => {
    if (!onDemandKey) {
      return NO_ON_DEMAND
    }
    const ids = new Set(onDemandKey.split('\n'))
    return new Map(hosts.filter((host) => ids.has(host.id)).map(({ id, name }) => [id, name]))
  }, [hosts, onDemandKey])
  return { unreachableHosts, onDemandHosts }
}
