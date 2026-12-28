import { useEffect } from 'react'
import { subscribeToDesktopNotifications } from '../../notifications/mobile-notifications'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** Presents each connected computer's notifications while a page draws Home, which the built-in Home does itself. */
export function useAppNotifications(): void {
  const connections = useRpcClientContext()
  useEffect(() => {
    const followed = new Map<string, { client: RpcClient; stop: () => void }>()
    const follow = (): void => {
      const live = new Map(
        connections
          .getAllClients()
          .filter(({ client }) => client.getState() === 'connected')
          .map(({ hostId, client }) => [hostId, client])
      )
      for (const [hostId, held] of followed) {
        if (live.get(hostId) !== held.client) {
          held.stop()
          followed.delete(hostId)
        }
      }
      for (const [hostId, client] of live) {
        if (!followed.has(hostId)) {
          followed.set(hostId, { client, stop: subscribeToDesktopNotifications(client, hostId) })
        }
      }
    }
    follow()
    const stop = connections.subscribeAllHosts(follow)
    return () => {
      stop()
      followed.forEach((held) => held.stop())
    }
  }, [connections])
}
