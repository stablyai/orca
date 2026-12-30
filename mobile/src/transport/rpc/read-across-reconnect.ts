import { throwIfSignalAborted } from '../../../../src/shared/concurrency/abort-signal-reason'
import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import type { RpcClient } from './rpc-client-contract'
import { waitForRpcClientReconnected } from './rpc-client-reconnect-wait'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'

const RECONNECT_WAIT_MS = 15 * 60_000
const CUTOVER_MAX_RETRIES = 5

/** For a screen that reads once: a read lost with the connection is asked again when it is back. */
export async function readAcrossReconnect<T>(
  client: RpcClient,
  read: () => Promise<T>,
  signal: AbortSignal
): Promise<T> {
  let retries = 0
  for (;;) {
    try {
      throwIfSignalAborted(signal)
      return await read()
    } catch (error) {
      if (client.getState() === 'connected') {
        // The state can lag the lost reply. A read that timed out on a live connection gets one more try.
        const allowed = isLogicalClientCutoverError(error)
          ? CUTOVER_MAX_RETRIES
          : isRpcDeliveryUnknown(error)
            ? 1
            : 0
        if (retries >= allowed) {
          throw error
        }
        retries += 1
      }
      if (!(await waitForRpcClientReconnected(client, RECONNECT_WAIT_MS, signal))) {
        throw error
      }
    }
  }
}
