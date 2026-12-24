import * as z from 'zod'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import type { RpcClient } from './rpc-client-contract'
import { waitForRpcClientReconnected } from './rpc-client-reconnect-wait'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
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
 * again; it rejects with the lost reply when the host cannot say, as an older or restarted one can't.
 */
export async function sendRememberedWrite(
  client: RpcClient,
  write: { method: string; repo?: string; options?: SendRequestOptions },
  send: (clientWriteId: string) => Promise<RpcResponse>
): Promise<RpcResponse> {
  const clientWriteId = randomV4Uuid()
  let unanswered: { lost: unknown } | { refused: RpcResponse }
  try {
    const reply = await send(clientWriteId)
    if (reply.ok || reply.error.code !== SERVER_LINK_LOST) {
      return reply
    }
    unanswered = { refused: reply }
  } catch (error) {
    if (!isWriteUnconfirmed(error)) {
      throw error
    }
    unanswered = { lost: error }
  }
  const { method, repo, options } = write
  const maxAsks = 'lost' in unanswered ? MAX_ASKS : 1
  for (let asks = 0; asks < maxAsks; asks += 1) {
    if (!(await waitForRpcClientReconnected(client, RECONNECT_WAIT_MS))) {
      break
    }
    const answer = await clientWriteAnswerRead
      .request(client, { method, clientWriteId, ...(repo ? { repo } : {}) }, options)
      .catch(() => null)
    if (answer?.ok) {
      return answer
    }
    // No answer on a live connection means the write is still running; asking again would only wait longer.
    if (answer || client.getState() === 'connected') {
      break
    }
  }
  if ('refused' in unanswered) {
    return unanswered.refused
  }
  throw unanswered.lost
}
