import * as z from 'zod'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import { CLIENT_WRITE_REFUSED } from '../../../../src/shared/rpc-contract/client-writes/client-write-params'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import { isMobileMethodUnavailableError } from './mobile-method-unavailable'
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

/** Only the host's own mark: an older host or a relay can fail the question while the write went through. */
function isWriteRefusal(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    CLIENT_WRITE_REFUSED in data &&
    data[CLIENT_WRITE_REFUSED] === true
  )
}

// A manual retry can recover a receipt whose own reply was lost. Only an explicit miss permits resending.
export async function readRememberedWrite(
  client: RpcClient,
  method: string,
  clientWriteId: string,
  options?: SendRequestOptions
): Promise<RpcResponse | null> {
  const answer = await clientWriteAnswerRead.request(client, { method, clientWriteId }, options)
  if (answer.ok || isWriteRefusal(answer.error.data)) {
    return answer
  }
  const { code, message } = answer.error
  if (code === RETRY_NOT_REPLAYABLE_CODE || isMobileMethodUnavailableError(code, message)) {
    return null
  }
  throw new Error(message)
}

/** `recovered`: the host told it after the reply was lost, maybe minutes after the tap. */
export type RememberedReply = { reply: RpcResponse; recovered: boolean }

type RememberedWrite = {
  method: string
  repo?: string
  options?: SendRequestOptions
  /** Shorter where the wait keeps a sheet open that can't be closed. */
  reconnectWaitMs?: number
}

/**
 * Asks the host for an earlier write's answer, which never writes again, and waits for one that still
 * runs. A refusal comes back as the reply; null when the host cannot say, as an older or restarted one can't.
 */
export async function recoverRememberedWrite(
  host: RpcClient,
  { method, options, reconnectWaitMs = RECONNECT_WAIT_MS }: RememberedWrite,
  clientWriteId: string
): Promise<RememberedReply | null> {
  for (let asks = 0; asks < MAX_ASKS; asks += 1) {
    if (!(await waitForRpcClientReconnected(host, reconnectWaitMs, options?.signal))) {
      return null
    }
    try {
      const answer = await clientWriteAnswerRead.request(host, { method, clientWriteId }, options)
      return answer.ok || isWriteRefusal(answer.error.data)
        ? { reply: answer, recovered: true }
        : null
    } catch (error) {
      // Timed out on a live connection: the write still runs, and asking again would only wait longer.
      if (host.getState() === 'connected' && !isLogicalClientCutoverError(error)) {
        return null
      }
    }
  }
  return null
}

// Fixed before the write: a client that routes by repo forgets its servers when the connection drops.
export const rememberedWriteHost = (client: RpcClient, repo: string | undefined): RpcClient =>
  client.requestRoute?.({ repo }).client ?? client

/** Sends a write once. After a lost reply it asks for the answer, and rejects with the lost reply when there is none. */
export async function sendRememberedWrite(
  client: RpcClient,
  write: RememberedWrite,
  send: (host: RpcClient, clientWriteId: string) => Promise<RpcResponse>
): Promise<RememberedReply> {
  const host = rememberedWriteHost(client, write.repo)
  const clientWriteId = randomV4Uuid()
  try {
    return { reply: await send(host, clientWriteId), recovered: false }
  } catch (lost) {
    if (!isWriteUnconfirmed(lost)) {
      throw lost
    }
    const answer = await recoverRememberedWrite(host, write, clientWriteId)
    if (!answer) {
      throw lost
    }
    return answer
  }
}
