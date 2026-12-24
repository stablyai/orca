import { sendReplayingAmbiguousDelivery } from '../../new-workspace/creation/replay-on-ambiguous-delivery'
import { isLogicalClientCutoverError } from '../connection/logical-client-cutover-error'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { readHostStatusReply } from '../../query/host-status-query'
import { readProbedHostCapabilities } from '../connection/host-status-probe-operations'
import type { RpcClient } from './rpc-client-contract'
import { isRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import type { RpcResponse } from './rpc-wire-types'

// Longer than a tunnel or a locked phone, and inside the 20 minutes a host remembers an answer.
const RECONNECT_WAIT_MS = 15 * 60_000

export type ReplayableWriteFields = {
  clientMutationId: string
  clientMutationReplayOnly?: true
}

/** The host may have done it: the reply was lost, or the connection moved while it was out. */
export function isWriteUnconfirmed(error: unknown): boolean {
  return isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)
}

// `params` pick the executing host on a client that routes by them; its server may be older than the desktop.
async function hostRemembersWrite(
  client: RpcClient,
  params: unknown,
  capability: string
): Promise<boolean> {
  try {
    const reply = await readHostStatusReply(client.requestRoute?.(params).client ?? client)
    return readProbedHostCapabilities(reply)?.includes(capability) === true
  } catch {
    return false
  }
}

/**
 * Sends a write the host must not run twice. After a lost reply it asks the same host for this write's
 * answer; it rejects with the lost reply when an older or restarted host cannot say.
 */
export async function sendReplayableWrite(
  client: RpcClient,
  write: { params: unknown; capability: string },
  send: (fields: ReplayableWriteFields) => Promise<RpcResponse>
): Promise<RpcResponse> {
  const clientMutationId = randomV4Uuid()
  let lost: unknown
  const { response, replayed } = await sendReplayingAmbiguousDelivery(
    client,
    async ({ replayOnly }) => {
      if (
        lost !== undefined &&
        !(await hostRemembersWrite(client, write.params, write.capability))
      ) {
        throw lost
      }
      try {
        return await send({
          clientMutationId,
          ...(replayOnly ? { clientMutationReplayOnly: true } : {})
        })
      } catch (error) {
        lost = error
        throw error
      }
    },
    { kind: 'durable', reconnectWaitMs: RECONNECT_WAIT_MS }
  )
  // A refused retry says nothing about what the first send did.
  if (replayed && !response.ok) {
    throw lost
  }
  return response
}
