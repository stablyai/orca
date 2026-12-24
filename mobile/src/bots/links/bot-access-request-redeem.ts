import * as z from 'zod'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { AccessRequestRedeemOutcome } from '../../../../src/shared/bots/bot-link-resolution'

const redeemOutcomeSchema = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('redeemed'), botId: z.string().min(1) }),
  z.looseObject({ kind: z.literal('not-here') }),
  z.looseObject({ kind: z.literal('not-owner') }),
  z.looseObject({ kind: z.literal('expired') }),
  z.looseObject({ kind: z.literal('unsupported') }),
  z.looseObject({ kind: z.literal('failed') })
])

const accessRequestRedeem = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.access.redeem-or-skip',
    method: 'bots.access.redeem',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-access-redeem', redeemOutcomeSchema)
  })
)

/** Asks one host to open an owner's "Review in Orca" link; the host spends the token only for a bot it has. */
export async function redeemBotAccessRequest(
  client: RpcClient,
  token: string
): Promise<AccessRequestRedeemOutcome<{ botId: string; runtimeId?: string }>> {
  try {
    const response = await accessRequestRedeem.request(client, { token })
    const reply = accessRequestRedeem.interpret(response)
    if (!reply.accepted) {
      return { kind: 'failed' }
    }
    return reply.value.kind === 'redeemed'
      ? { ...reply.value, runtimeId: response._meta?.runtimeId }
      : reply.value
  } catch {
    return { kind: 'failed' }
  }
}
