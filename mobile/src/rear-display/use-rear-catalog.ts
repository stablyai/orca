import { useEffect, useState } from 'react'
import { readStoredHomeTabHost } from '../home/tabs/home-tab-host'
import { selectConnectableHostProfiles } from '../host-catalog/host-catalog-selection'
import { invalidateHostCredentials, loadHostCatalog } from '../host-catalog/host-store'
import { seedUserDisconnectedHosts } from '../host-catalog/host-user-disconnect'
import {
  evictHostDeviceKeyCache,
  peekActiveHostDeviceKey
} from '../host-credentials/host-device-key-store'
import { clearMobileDeviceKeyBearerFallback } from '../transport/encryption/mobile-device-key-auth-session'
import {
  HOME_AUTO_CONNECT_LIMIT,
  selectHomeAutoConnectHostIds
} from '../transport/hosts/home-host-auto-connect'
import type { RearSource } from './rear-cache'
import { catalogSource, retireRearReadings, watchRearControls } from './rear-storage'

export type RearCatalog = {
  sources: RearSource[]
  usage: RearSource | undefined
  paired: boolean
  key: string
  sessions: Map<string, RearSource | null>
}

async function readCatalog(current: () => boolean): Promise<RearCatalog | null> {
  const [catalog, selected] = await Promise.all([loadHostCatalog(), readStoredHomeTabHost('usage')])
  if (!current()) {
    return null
  }
  // Only the front process changes this preference. A running board may have been
  // started while the computer was disconnected and must observe a later Connect.
  seedUserDisconnectedHosts(catalog, 'external')
  const sessions = new Map(catalog.map((host) => [host.id, catalogSource(host)]))
  const profiles = selectConnectableHostProfiles(catalog).filter(({ id }) => sessions.get(id))
  const ids = selectHomeAutoConnectHostIds(profiles)
  // A paired but offline (or deliberately disconnected) desktop must not silently show
  // another computer's numbers just because the other socket connected first.
  const preferred = selected && sessions.has(selected) ? selected : ids[0]
  if (preferred && profiles.some(({ id }) => id === preferred) && !ids.includes(preferred)) {
    ids.splice(HOME_AUTO_CONNECT_LIMIT - 1, 1, preferred)
  }
  const sources = ids.flatMap((hostId) => {
    const source = sessions.get(hostId)
    return source ? [source] : []
  })
  return {
    sources,
    usage: sources.find(({ hostId }) => hostId === preferred),
    paired: catalog.length > 0,
    key: JSON.stringify(
      catalog
        .map(
          ({ id, relay, directEndpointOrigin, credentialStatus }) =>
            [
              id,
              sessions.get(id)?.session,
              credentialStatus,
              Boolean(relay),
              directEndpointOrigin,
              peekActiveHostDeviceKey(id)?.deviceId
            ] as const
        )
        .sort(([a], [b]) => a.localeCompare(b))
    ),
    sessions
  }
}

function reloadCredentials() {
  clearMobileDeviceKeyBearerFallback()
  invalidateHostCredentials()
}

export function useRearCatalog() {
  const [catalog, setCatalog] = useState<RearCatalog | null>(null)
  useEffect(() => {
    let revision = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let previous: RearCatalog | null = null
    async function refresh(reset: boolean) {
      clearTimeout(timer)
      const pass = ++revision
      if (reset) {
        setCatalog(null)
        reloadCredentials()
      } else {
        // The front app can migrate a bearer token without changing the pairing.
        // Recheck cached absence for the displayed hosts before the catalog warms
        // their keys. Only a changed device ID needs new clients and fresh tokens.
        for (const { hostId } of previous?.sources ?? []) {
          if (!peekActiveHostDeviceKey(hostId)) {
            evictHostDeviceKeyCache(hostId)
          }
        }
      }
      const current = () => pass === revision
      let next = await readCatalog(current).catch(() => null)
      if (pass !== revision) {
        return
      }
      if (!reset && previous && next && previous.key !== next.key) {
        // Missed file event while suspended. Never reconnect with another process's old token.
        setCatalog(null)
        reloadCredentials()
        next = await readCatalog(current).catch(() => null)
        if (pass !== revision) {
          return
        }
      }
      if (next) {
        for (const old of previous?.sessions.values() ?? []) {
          if (old && next.sessions.get(old.hostId)?.session !== old.session) {
            retireRearReadings(old)
          }
        }
        previous = next
      } else {
        // The next read may be the first one after a re-pair, even with no file watcher.
        reloadCredentials()
      }
      const result = next
      setCatalog((prior) => {
        if (
          prior &&
          result &&
          prior.key === result.key &&
          prior.usage?.hostId === result.usage?.hostId &&
          prior.sources.length === result.sources.length &&
          result.sources.every((source, at) => source.hostId === prior.sources[at]?.hostId)
        ) {
          return prior
        }
        return result
      })
      timer = setTimeout(() => void refresh(false), next?.paired ? 30000 : 4000)
    }
    const stop = watchRearControls((selectionOnly) => void refresh(!selectionOnly))
    void refresh(true)
    return () => {
      revision += 1
      clearTimeout(timer)
      stop?.()
    }
  }, [])
  return catalog
}
