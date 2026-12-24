import * as z from 'zod'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import type { RpcClient } from './rpc-client-contract'
import { waitForRpcClientReconnected } from './rpc-client-reconnect-wait'
import { isRpcDeliveryUnknown, markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import { bindDeferredRpcOperation, defineRpcOperation } from './rpc-operation'
import { rpcResultVariant } from './rpc-operation-result-reader'
import type { SendRequestOptions } from './unvalidated-rpc-request-port'
import type { RpcResponse } from './rpc-wire-types'

// Longer than a tunnel or a locked phone, and inside the 20 minutes a host keeps an answer.
const RECONNECT_WAIT_MS = 15 * 60_000
const MAX_ASKS = 3
// The desktop's reply when its link to a paired server was down, or dropped with the write already sent.
const SERVER_LINK_LOST = 'remote_runtime_unavailable'

// The write's own operation reads the answer.
const clientWriteAnswerRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'client-write.answer',
    method: 'clientWrite.answer',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('client-write-answer', z.unknown())
  })
)

/** The host may have done it: the reply was lost, or the connection moved while it was out. */
export function isWriteUnconfirmed(error: unknown): boolean {
  return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
}

/**
 * Sends a write once. After a lost reply it asks the host for that write's answer, which never writes
 * again; it rejects with a lost reply when the host cannot say, as an older or restarted one can't.
 */
export async function sendRememberedWrite(
  client: RpcClient,
  write: { method: string; repo?: string; options?: SendRequestOptions },
  send: (host: RpcClient, clientWriteId: string) => Promise<RpcResponse>
): Promise<RpcResponse> {
  // Fixed before the write: a client that routes by repo forgets its servers when the connection drops.
  const host = client.requestRoute?.({ repo: write.repo }).client ?? client
  const clientWriteId = randomV4Uuid()
  let lost: unknown
  try {
    const reply = await send(host, clientWriteId)
    if (reply.ok || reply.error.code !== SERVER_LINK_LOST) {
      return reply
    }
    lost = markRpcDeliveryUnknown(new Error(reply.error.message))
  } catch (error) {
    if (!isWriteUnconfirmed(error)) {
      throw error
    }
    lost = error
  }
  for (let asks = 0; asks < MAX_ASKS; asks += 1) {
    if (!(await waitForRpcClientReconnected(host, RECONNECT_WAIT_MS))) {
      break
    }
    const answer = await clientWriteAnswerRead
      .request(host, { method: write.method, clientWriteId }, write.options)
      .catch(() => null)
    if (answer?.ok) {
      return answer
    }
    // No answer on a live connection means the write is still running; asking again would only wait longer.
    if (answer || host.getState() === 'connected') {
      break
    }
  }
  throw lost
}
