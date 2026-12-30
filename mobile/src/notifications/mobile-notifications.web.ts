import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** Only the app can present a notification; it follows each computer itself while a page draws Home. */
export function subscribeToDesktopNotifications(_client: RpcClient, _hostId: string): () => void {
  return () => {}
}
