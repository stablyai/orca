import { useMemo, useSyncExternalStore } from 'react'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { startRuntimeCapabilityProbe } from './runtime-capability-probe'

export function useRuntimeCapability(
  client: RpcClient | null,
  connected: boolean,
  capability: string
): boolean {
  const store = useMemo(() => {
    let supported = false
    return {
      getSnapshot: () => supported,
      subscribe: (notify: () => void) => {
        if (!client || !connected) {
          return () => {}
        }
        return startRuntimeCapabilityProbe(client, (capabilities) => {
          supported = capabilities.includes(capability)
          notify()
        })
      }
    }
  }, [client, connected, capability])
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
