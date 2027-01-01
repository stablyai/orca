import type { RpcClient } from './rpc-client-contract'
import { waitForRpcClientReconnected } from './rpc-client-reconnect-wait'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

// From the request on. Past it, saying the request failed helps more than waiting for the connection.
const RECONNECT_WITHIN_MS = 25_000

/**
 * Whether a call's reply was lost with the connection and the connection is back: the caller then asks
 * what became of it. False when it was refused, timed out, or the computer stays away.
 */
export async function reconnectedAfterLostReply(
  client: RpcClient,
  error: unknown,
  sentAt: number
): Promise<boolean> {
  if (!isRpcDeliveryUnknown(error)) {
    return false
  }
  // The page can hear that the call failed just before it hears that the connection dropped.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const left = sentAt + RECONNECT_WITHIN_MS - Date.now()
  return left > 0 && (await waitForRpcClientReconnected(client, left))
}
