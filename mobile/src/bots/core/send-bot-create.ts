import { translate } from '../../i18n/mobile-i18n'
import { isWriteUnconfirmed, sendRememberedWrite } from '../../transport/rpc/remembered-write'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

// The sheet can't be closed while it creates.
const RECONNECT_WAIT_MS = 30_000

/** Creates a bot or group once: a lost reply is asked for, never sent again. */
export async function sendBotCreate(
  client: RpcClient,
  method: string,
  send: (host: RpcClient, clientWriteId: string) => Promise<RpcResponse>
): Promise<RpcResponse> {
  try {
    const sent = await sendRememberedWrite(
      client,
      { method, reconnectWaitMs: RECONNECT_WAIT_MS },
      send
    )
    return sent.reply
  } catch (error) {
    throw isWriteUnconfirmed(error)
      ? new Error(
          translate(
            'bots.new.unconfirmed',
            'Not confirmed. Check the Bots list before creating it again.'
          )
        )
      : error
  }
}
