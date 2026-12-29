import { useCallback, useEffect, useRef, useState } from 'react'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useIsFocused } from 'expo-router'
import { useRpcClientContext } from '../../transport/connection/client-context'

/**
 * The public key of `hostId` while it refuses this phone and the sign-in can pair it again; one paired
 * by code needs its code. `renewed` ends it, and it is asked for once per screen.
 */
export function useRenewRefusedComputer(hostId: string): {
  refused: string | null
  renewed: () => void
} {
  const clients = useRpcClientContext()
  const [refused, setRefused] = useState<{ hostId: string; publicKey: string } | null>(null)
  const asked = useRef<string | null>(null)
  const focused = useIsFocused()
  useEffect(() => {
    if (!focused) {
      return undefined
    }
    let left = false
    // Over the relay one refusal is no proof yet; `isPairingRejected` counts those.
    const refuses = () =>
      clients.isPairingRejected(hostId) ||
      (clients.getState(hostId) === 'auth-failed' && clients.getActivePath(hostId) !== 'relay')
    const check = async () => {
      if (!refuses() || asked.current === hostId) {
        return
      }
      const host = (await loadHostCatalog().catch(() => [])).find((one) => one.id === hostId)
      if (!left && host?.openedBy && refuses() && asked.current !== hostId) {
        asked.current = hostId
        setRefused({ hostId, publicKey: host.publicKeyB64 })
      }
    }
    void check()
    const stop = clients.subscribeHostState(hostId, () => void check())
    return () => {
      left = true
      stop()
    }
  }, [clients, focused, hostId])
  return {
    refused: refused?.hostId === hostId ? refused.publicKey : null,
    renewed: useCallback(() => setRefused(null), [])
  }
}
