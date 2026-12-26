import { useEffect } from 'react'
import { AppState } from 'react-native'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { canPinBotShortcuts, refreshBotShortcuts } from './bot-home-shortcut'

/** Brings pinned bots up to date when a computer connects and when the app comes back. The app can
 *  reopen straight into a desktop-served page, whose own bot reads never reach native code. */
export function BotShortcutRefresh() {
  const { getAllClients, subscribeAllHosts } = useRpcClientContext()
  useEffect(() => {
    if (!canPinBotShortcuts()) {
      return
    }
    const watched = new Map<RpcClient, () => void>()
    const refresh = (client: RpcClient, hostId: string) => {
      if (client.getState() === 'connected' && AppState.currentState !== 'background') {
        void refreshBotShortcuts(client, hostId).catch((error: unknown) =>
          console.warn('[bot-home-shortcut] could not update a pinned bot', error)
        )
      }
    }
    const watchClients = () => {
      const open = new Map(getAllClients().map(({ client, hostId }) => [client, hostId]))
      for (const [client, stop] of watched) {
        if (!open.has(client)) {
          stop()
          watched.delete(client)
        }
      }
      for (const [client, hostId] of open) {
        if (!watched.has(client)) {
          watched.set(
            client,
            client.onStateChange(() => refresh(client, hostId))
          )
          refresh(client, hostId)
        }
      }
    }
    watchClients()
    const stopHosts = subscribeAllHosts(watchClients)
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        getAllClients().forEach(({ client, hostId }) => refresh(client, hostId))
      }
    })
    return () => {
      stopHosts()
      appState.remove()
      watched.forEach((stop) => stop())
    }
  }, [getAllClients, subscribeAllHosts])
  return null
}
