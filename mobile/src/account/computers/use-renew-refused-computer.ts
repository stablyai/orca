import { useCallback, useEffect, useRef, useState } from 'react'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'

/** Over the relay one refusal is no proof yet, so its counted ones are read. A removed phone often hears only the relay's own. */
export function refusesPhone(clients: RpcClientContextValue, hostId: string): boolean {
  return (
    clients.isPairingRejected(hostId) ||
    clients.getRelayHostReachability(hostId) === 'credential-refused' ||
    (clients.getState(hostId) === 'auth-failed' && clients.getActivePath(hostId) !== 'relay')
  )
}

/**
 * The public key of `hostId` while it refuses this phone and the sign-in can pair it again; one paired
 * by code needs its code. `renewed` or a connection ends it, and it is asked for once per screen.
 */
export function useRenewRefusedComputer(hostId: string): {
  refused: string | null
  renewed: () => void
} {
  const clients = useRpcClientContext()
  const [refused, setRefused] = useState<{ hostId: string; publicKey: string } | null>(null)
  const asked = useRef<string | null>(null)
  const focused = useAppScreenFocused()
  useEffect(() => {
    if (!focused) {
      return undefined
    }
    let left = false
    const refuses = () => refusesPhone(clients, hostId)
    const check = async () => {
      // A short trouble of the relay can look like a refusal, so a phone that is let in after all needs no renewal.
      if (clients.getState(hostId) === 'connected') {
        setRefused(null)
        return
      }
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
