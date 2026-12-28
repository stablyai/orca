import { useCallback, useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { useReadOnFocus, useShown } from '../account/computers/use-account-computers'
import { sortHostsByLastConnected } from '../host-catalog/host-catalog-selection'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { AppPageSource } from '../mobile-web-shell/app-page/app-page-generation'
import { hostConnectionEpoch } from '../query/host-status-query'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { HOME_PAGE_ENABLED, prepareNextHomePage } from './home-launch'

// Past the first reads of whatever screen the connection serves.
const SETTLE_MS = 3_000

// The connection each computer last answered over: updating Orca there always makes a new one.
const askedOver = new WeakMap<RpcClient, string>()

function settling(run: () => void): { settle: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => clearTimeout(timer)
  return {
    settle: () => {
      stop()
      timer = setTimeout(run, SETTLE_MS)
    },
    stop
  }
}

/**
 * The paired computers, most recent first (null until read). It also asks each one, once per connection, for
 * a newer page, so the next launch opens the newest without anyone opening a computer.
 */
export function useNextHomePage(): readonly string[] | null {
  const connections = useRpcClientContext()
  const [stored, setStored] = useState<HostCatalogEntry[] | null>(null)
  const shown = useShown(stored)
  const shownIds = shown && sortHostsByLastConnected(shown).map(({ id }) => id)
  // By value, as a list read again must not start the look over.
  const idsKey = shownIds === null ? null : JSON.stringify(shownIds)
  const hostIds = useMemo(
    (): readonly string[] | null => (idsKey === null ? null : JSON.parse(idsKey)),
    [idsKey]
  )
  useReadOnFocus(
    useCallback(() => {
      let stale = false
      void loadHostCatalog().then(
        (catalog) => {
          if (!stale) {
            setStored(catalog)
          }
        },
        // An unread list proves nothing about the computers; Home stays as it is.
        () => undefined
      )
      return () => {
        stale = true
      }
    }, [])
  )

  useEffect(() => {
    if (!HOME_PAGE_ENABLED || hostIds === null) {
      return
    }
    let looking = new AbortController()
    const look = async (): Promise<void> => {
      const sources = hostIds.flatMap((hostId): (AppPageSource & { epoch: string })[] => {
        const client = connections.getExistingClient(hostId)
        const epoch = client === null ? '' : hostConnectionEpoch(client)
        return client !== null &&
          connections.getState(hostId) === 'connected' &&
          askedOver.get(client) !== epoch
          ? [{ hostId, client, epoch }]
          : []
      })
      // Stopped halfway, the files that landed are kept and the next look asks again for the rest.
      if (sources.length > 0 && (await prepareNextHomePage(sources, looking.signal))) {
        sources.forEach(({ client, epoch }) => askedOver.set(client, epoch))
      }
    }
    const { settle, stop } = settling(() => void look())
    settle()
    const stops = hostIds.map((id) =>
      connections.subscribeHostState(id, (state) => {
        if (state === 'connected') {
          settle()
        }
      })
    )
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        looking.abort()
        stop()
      } else if (state === 'active' && looking.signal.aborted) {
        looking = new AbortController()
        settle()
      }
    })
    return () => {
      looking.abort()
      stop()
      change.remove()
      stops.forEach((stop) => stop())
    }
  }, [connections, hostIds])
  return hostIds
}
