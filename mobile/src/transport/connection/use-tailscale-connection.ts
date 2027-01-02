import { useEffect, type RefObject } from 'react'
import { AppState } from 'react-native'
import {
  hasTailscale,
  readSystemRoutes,
  readTailscale,
  setTailscaleForeground,
  subscribeTailscale
} from '../../tailscale/tailscale'
import { subscribeConnectionRevival } from '../../diagnostics/connection/connection-revival-signal'
import type { HostClientStoreEntry } from './host-entry-opener'

export function useTailscaleConnection(storeRef: RefObject<Map<string, HostClientStoreEntry>>) {
  useEffect(() => {
    if (!hasTailscale()) {
      return
    }
    let connected = false
    const unsubscribe = subscribeTailscale(() => {
      const next = readTailscale().state === 'connected' && readSystemRoutes() !== null
      if (next === connected) {
        return
      }
      connected = next
      for (const { client } of storeRef.current.values()) {
        try {
          const path = client.getActivePath?.()
          if (path === 'tailscale' && next && client.getState() !== 'connected') {
            client.notifyForeground('focus')
          } else if (path === 'tailscale' || path === 'relay') {
            client.notifyForeground('network-change')
          }
        } catch {
          // A stale client must not block the other hosts from reconnecting.
        }
      }
    })
    setTailscaleForeground(AppState.currentState !== 'background')
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        setTailscaleForeground(false)
      } else if (state === 'active') {
        setTailscaleForeground(true)
      }
    })
    const stopRevival = subscribeConnectionRevival((reason) => {
      if (reason === 'network-change' && AppState.currentState === 'active') {
        setTailscaleForeground(true)
      }
    })
    return () => {
      stopRevival()
      sub.remove()
      unsubscribe()
      setTailscaleForeground(false)
    }
  }, [storeRef])
}
