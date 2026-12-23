import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import type { SavedThread } from './thread-record'

const WORKER_KEPT_MS = 30 * 24 * 60 * 60 * 1000

/** Orca starts workers by the dozen, so old ones leave the history instead of filling Done. */
function isExpiredWorker(row: SavedThread, now: number) {
  return row.origin === 'delegated' && row.at < now - WORKER_KEPT_MS
}

export function useProfileHistory() {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const persistent = !!profile && !isWebClientLocation() && typeof indexedDB !== 'undefined'
  const [history, setHistory] = useState<{
    profile: typeof profile
    rows: Map<string, SavedThread>
    live?: Map<string, SavedThread>
  }>(() => ({ profile, rows: new Map() }))
  const [loaded, setLoaded] = useState<{ profile: typeof profile; writable: boolean } | null>(null)

  const ready = !persistent || loaded?.profile === profile
  const writable = persistent && loaded?.profile === profile && loaded?.writable === true
  useEffect(() => {
    setLoaded(null)
    let disposed = false
    if (persistent) {
      const writer = writerForProfile(profile)
      void writer
        .load()
        .then((rows) => {
          if (disposed) {
            return
          }
          const expired = [...rows.values()].filter((row) => isExpiredWorker(row, Date.now()))
          expired.forEach((row) => rows.delete(row.key))
          void writer.write(
            [],
            expired.map((row) => row.key)
          )
          setHistory({ profile, rows })
          setLoaded({ profile, writable: true })
        })
        .catch((error) => {
          console.warn('Could not load thread history', error)
          if (!disposed) {
            setLoaded({ profile, writable: false })
          }
        })
    }
    return () => {
      disposed = true
    }
  }, [profile, persistent])
  const writer = writable && profile ? writerForProfile(profile) : null
  return { profile, persistent, history, setHistory, ready, writer }
}
