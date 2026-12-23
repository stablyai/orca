import { useContext, useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import { SidebarThreadHistory } from '../SidebarSections'

export function useProfileHistory() {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const persistent = !!profile && !isWebClientLocation() && typeof indexedDB !== 'undefined'
  const historyState = useContext(SidebarThreadHistory)
  if (!historyState) {
    throw new Error('Thread history requires a sidebar history provider')
  }
  const [history, setHistory] = historyState
  const [loaded, setLoaded] = useState<{ profile: typeof profile; writable: boolean } | null>(null)

  const ready = !persistent || loaded?.profile === profile
  const writable = persistent && loaded?.profile === profile && loaded?.writable === true
  useEffect(() => {
    setLoaded(null)
    let disposed = false
    if (persistent) {
      void writerForProfile(profile)
        .load()
        .then((rows) => {
          if (disposed) {
            return
          }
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
  }, [profile, persistent, setHistory])
  const writer = writable && profile ? writerForProfile(profile) : null
  return { profile, persistent, history, setHistory, ready, writer }
}
