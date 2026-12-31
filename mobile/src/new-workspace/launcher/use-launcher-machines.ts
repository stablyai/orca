import { useEffect, useMemo, useState } from 'react'
import type { HostProfile } from '../../host-catalog/host-profile'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../../host-catalog/host-catalog-selection'
import { loadHostCatalog, peekHostCatalog } from '../../host-catalog/host-store'
import { useAllHostClients } from '../../transport/connection/use-all-host-clients'
import { loadLastLauncherHost } from './last-launcher-host'
import { hasLauncherText } from './use-launcher-draft'

const NONE: string[] = []
const NO_HOSTS: HostProfile[] = []
const NO_AUTO_CONNECT = { autoConnectHostIds: NONE }

/** The paired computers, which of them can be reached, and the one the launcher starts on. */
export function useLauncherMachines(offered: readonly string[], resume: boolean) {
  const [loaded, setLoaded] = useState<{ hosts: HostProfile[]; start: string | null } | null>(null)
  const key = offered.join(',')
  useEffect(() => {
    let live = true
    const ids = key.split(',').filter(Boolean)
    const cached = peekHostCatalog()
    const profiles = cached && selectConnectableHostProfiles(cached)
    const ready = new Set(profiles?.map((host) => host.id))
    const catalog =
      profiles && ids.every((id) => ready.has(id))
        ? profiles
        : loadHostCatalog().then(selectConnectableHostProfiles, () => [])
    void Promise.all([catalog, resume || ids.length > 1 ? loadLastLauncherHost() : null]).then(
      async ([entries, last]) => {
        const hosts = sortHostsByLastConnected(entries)
        const available = entries === profiles ? ready : new Set(hosts.map((host) => host.id))
        const choices = ids.filter((id) => available.has(id))
        const startsOnLast =
          last !== null &&
          (choices.includes(last) ||
            (resume && available.has(last) && (await hasLauncherText(last))))
        if (live) {
          setLoaded({ hosts, start: (startsOnLast ? last : choices[0]) ?? null })
        }
      }
    )
    return () => {
      live = false
    }
  }, [key, resume])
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
    start: offered.length === 1 && !resume ? offered[0] : loaded?.start,
    offline
  }
}
