import { useEffect, useMemo, useState } from 'react'
import { shownNow } from '../../account/computers/use-account-computers'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../../host-catalog/host-catalog-selection'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useAllHostClients } from '../../transport/connection/use-all-host-clients'
import { loadLastLauncherHost } from './last-launcher-host'

const NONE: string[] = []
const NO_HOSTS: HostProfile[] = []
const NO_AUTO_CONNECT = { autoConnectHostIds: NONE }

/** The paired computers, which of them can be reached, and the one the launcher starts on. */
export function useLauncherMachines(offered: readonly string[]) {
  const [loaded, setLoaded] = useState<{ hosts: HostProfile[]; start: string | null } | null>(null)
  const key = offered.join(',')
  useEffect(() => {
    let live = true
    void Promise.all([
      loadHostCatalog().then(
        (catalog) => {
          const shown = shownNow(catalog)
          // The only one offered stays, as the launcher starts on it.
          return selectConnectableHostProfiles(
            catalog.filter((host) => host.id === key || shown.includes(host))
          )
        },
        () => []
      ),
      loadLastLauncherHost()
    ]).then(([profiles, last]) => {
      if (!live) {
        return
      }
      const hosts = sortHostsByLastConnected(profiles)
      const ids = key.split(',').filter((id) => hosts.some((host) => host.id === id))
      setLoaded({ hosts, start: (last && ids.includes(last) ? last : ids[0]) ?? null })
    })
    return () => {
      live = false
    }
  }, [key])
  const hostIds = useMemo(() => loaded?.hosts.map((host) => host.id) ?? NONE, [loaded])
  const clients = useAllHostClients(hostIds, NO_AUTO_CONNECT)
  const offline = useMemo(
    () =>
      new Set(
        clients.flatMap(({ hostId, state, pairingRejected, relayHostReachability }) =>
          state !== 'connected' &&
          (state === 'disconnected' ||
            state === 'auth-failed' ||
            pairingRejected ||
            ['host-offline', 'host-unresponsive', 'signed-out', 'credential-refused'].includes(
              relayHostReachability
            ))
            ? [hostId]
            : []
        )
      ),
    [clients]
  )
  return {
    loaded: loaded !== null,
    hosts: loaded?.hosts ?? NO_HOSTS,
    start: offered.length === 1 ? offered[0] : loaded?.start,
    offline
  }
}
