import { useEffect, useState } from 'react'
import { readStoredHomeTabHost } from '../home/tabs/home-tab-host'
import { selectConnectableHostProfiles } from '../host-catalog/host-catalog-selection'
import { invalidateHostCredentials, loadHostCatalog } from '../host-catalog/host-store'
import { seedUserDisconnectedHosts } from '../host-catalog/host-user-disconnect'
import {
  HOME_AUTO_CONNECT_LIMIT,
  selectHomeAutoConnectHostIds
} from '../transport/hosts/home-host-auto-connect'
import { rearSession, watchRearControls, type RearSource } from './rear-storage'

export type RearCatalog = {
  sources: RearSource[]
  usage: RearSource | undefined
  paired: boolean
  key: string
}

async function readCatalog(current: () => boolean): Promise<RearCatalog | null> {
  const [catalog, selected] = await Promise.all([loadHostCatalog(), readStoredHomeTabHost('usage')])
  if (!current()) {
    return null
  }
  // Only the front process changes this preference. A running board may have been
  // started while the computer was disconnected and must observe a later Connect.
  seedUserDisconnectedHosts(catalog, 'external')
  const sessions = new Map(
    catalog.map(({ id, userDisconnected }) => [id, userDisconnected ? null : rearSession(id)])
  )
  const profiles = selectConnectableHostProfiles(catalog).filter(({ id }) => sessions.get(id))
  const ids = selectHomeAutoConnectHostIds(profiles)
  // A paired but offline (or deliberately disconnected) desktop must not silently show
  // another computer's numbers just because the other socket connected first.
  const preferred = selected && sessions.has(selected) ? selected : ids[0]
  if (preferred && profiles.some(({ id }) => id === preferred) && !ids.includes(preferred)) {
    ids.splice(HOME_AUTO_CONNECT_LIMIT - 1, 1, preferred)
  }
  const sources = ids.flatMap((hostId) => {
    const session = sessions.get(hostId)
    return session ? [{ hostId, session }] : []
  })
  return {
    sources,
    usage: sources.find(({ hostId }) => hostId === preferred),
    paired: catalog.length > 0,
    key: JSON.stringify([...sessions].sort(([a], [b]) => a.localeCompare(b)))
  }
}

export function useRearCatalog() {
  const [catalog, setCatalog] = useState<RearCatalog | null>(null)
  useEffect(() => {
    let revision = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let previousKey: string | undefined
    async function refresh(reset: boolean) {
      clearTimeout(timer)
      const pass = ++revision
      if (reset) {
        setCatalog(null)
        previousKey = undefined
        invalidateHostCredentials()
      }
      const current = () => pass === revision
      let next = await readCatalog(current).catch(() => null)
      if (pass !== revision) {
        return
      }
      if (previousKey && next && previousKey !== next.key) {
        // Missed file event while suspended. Never reconnect with another process's old token.
        setCatalog(null)
        previousKey = undefined
        invalidateHostCredentials()
        next = await readCatalog(current).catch(() => null)
        if (pass !== revision) {
          return
        }
      }
      previousKey = next?.key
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
