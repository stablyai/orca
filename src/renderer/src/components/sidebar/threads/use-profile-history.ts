import { useEffect, useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import { useSidebarThreadHistory } from '../SidebarSections'

export function useProfileHistory() {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const persistent = !!profile && !isWebClientLocation() && typeof indexedDB !== 'undefined'
  const { history, setHistory, loaded, setLoaded, saves, setSaves } = useSidebarThreadHistory()
  const saving = useMemo(
    () => new Set(saves.filter((save) => save.profile === profile).map((save) => save.row.key)),
    [saves, profile]
  )
  const [failed, setFailed] = useState<string | null>(null)
  const writable = persistent && loaded === profile
  const ready = !persistent || writable || failed === profile
  useEffect(() => {
    // Reloading on layout changes would clone pending stops still owned by a delete.
    setFailed(null)
    if (loaded) {
      if (!writable) {
        setLoaded(null)
      }
      return
    }
    let disposed = false
    if (persistent) {
      void writerForProfile(profile)
        .load()
        .then((rows) => {
          if (disposed) {
            return
          }
          setHistory({ profile, rows })
          setLoaded(profile)
        })
        .catch((error) => {
          console.warn('Could not load thread history', error)
          if (!disposed) {
            setFailed(profile)
          }
        })
    }
    return () => {
      disposed = true
    }
  }, [profile, persistent, setHistory, loaded, setLoaded, writable])
  const writer = writable && profile ? writerForProfile(profile) : null
  return { profile, persistent, history, setHistory, ready, writer, saving, setSaves }
}
