import { useCallback, useEffect, useMemo, useState } from 'react'
import { useReadOnFocus, useShown } from '../../account/computers/use-account-computers'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { subscribeAccountsSnapshots } from '../../accounts/accounts-snapshot-stream'
import { sortHostsByLastConnected } from '../../host-catalog/host-catalog-selection'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { loadHostCatalog } from '../../host-catalog/host-store'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useAllHostClients } from '../../transport/connection/use-all-host-clients'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { projectHomeHostConnections } from '../home-host-connection-projection'
import { useCalmHomeHostStates } from '../use-calm-home-host-states'
import { UsageWidgetSync } from './UsageWidgetSync'

const NO_HOST_IDS: readonly string[] = []

type OnUsage = (hostId: string, snapshot: AccountsSnapshot | null) => void

function HostUsage(props: { hostId: string; client: RpcClient; onUsage: OnUsage }): null {
  const { hostId, client, onUsage } = props
  useEffect(() => {
    let stop: (() => void) | null = null
    const follow = (state: ConnectionState): void => {
      if (state === 'connected') {
        stop ??= subscribeAccountsSnapshots(client, {
          onSnapshot: (snapshot) => onUsage(hostId, snapshot),
          onInvalidSnapshot: () => onUsage(hostId, null),
          onStreamError: () => {}
        })
      } else {
        stop?.()
        stop = null
      }
    }
    follow(client.getState())
    const stopState = client.onStateChange(follow)
    return () => {
      stopState()
      stop?.()
    }
  }, [client, hostId, onUsage])
  return null
}

/** Feeds the widget while a page draws Home, which reads its usage where the app can't see it. */
export function UsageWidgetPageSync() {
  const [stored, setStored] = useState<HostCatalogEntry[] | null>(null)
  const shown = useShown(stored)
  useReadOnFocus(
    useCallback(() => {
      let stale = false
      void loadHostCatalog().then(
        (catalog) => {
          if (!stale) {
            setStored(catalog)
          }
        },
        // An unread list proves nothing about the computers.
        () => undefined
      )
      return () => {
        stale = true
      }
    }, [])
  )
  const hosts = useMemo(() => sortHostsByLastConnected(shown ?? []), [shown])
  const hostIds = useMemo(() => hosts.map(({ id }) => id), [hosts])
  // The page holds the connections; this only follows them.
  const clients = useAllHostClients(hostIds, { autoConnectHostIds: NO_HOST_IDS })
  const [hostStates, lastConnected, connections] = useMemo(
    () => [
      Object.fromEntries(clients.map(({ hostId, state }) => [hostId, state])),
      Object.fromEntries(
        clients.map(({ hostId, client }) => [hostId, client.getLastConnectedAt()])
      ),
      projectHomeHostConnections(clients)
    ],
    [clients]
  )
  // As on the app's own Home, a short drop or a return from the background isn't offline.
  const states = useCalmHomeHostStates(hostStates, lastConnected, connections)
  const [usage, setUsage] = useState<Readonly<Record<string, AccountsSnapshot | null>>>({})
  const onUsage = useCallback<OnUsage>(
    (hostId, snapshot) => setUsage((previous) => ({ ...previous, [hostId]: snapshot })),
    []
  )
  const accountsByHost = useMemo(
    () =>
      Object.fromEntries(
        hostIds.flatMap((id): [string, AccountsSnapshot][] => {
          const snapshot = usage[id]
          return snapshot && states[id] === 'connected' ? [[id, snapshot]] : []
        })
      ),
    [hostIds, usage, states]
  )
  return (
    <>
      {clients.map(({ hostId, client }) => (
        <HostUsage key={hostId} hostId={hostId} client={client} onUsage={onUsage} />
      ))}
      <UsageWidgetSync
        data={{
          sortedHostCatalog: hosts,
          hostCatalogAuthoritative: shown !== null,
          accountsByHost
        }}
      />
    </>
  )
}
