import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import type { SavedThread } from './thread-record'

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
  }, [profile, persistent])
  useEffect(() => {
    const retire = ({ profile: owner, key }: { profile: string; key: string }) => {
      if (owner !== profile) {
        return
      }
      setHistory((prev) => {
        const rows = new Map(prev.rows)
        const live = new Map(prev.live)
        rows.delete(key)
        live.delete(key)
        return { ...prev, rows, live }
      })
    }
    const listen = (event: Event) => {
      if (event instanceof CustomEvent) {
        retire(event.detail)
      }
    }
    window.addEventListener('orca-thread-retired', listen)
    if (typeof BroadcastChannel === 'undefined') {
      return () => window.removeEventListener('orca-thread-retired', listen)
    }
    const channel = new BroadcastChannel('orca-thread-retired')
    channel.onmessage = (event) => retire(event.data)
    return () => {
      window.removeEventListener('orca-thread-retired', listen)
      channel.close()
    }
  }, [profile])
  const writer = writable && profile ? writerForProfile(profile) : null
  return { profile, persistent, history, setHistory, ready, writer }
}
