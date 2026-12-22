import * as z from 'zod'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import { readHostBots } from './host-bots-read'
import type { AccessRequestRedeemOutcome } from '../../../src/shared/bots/bot-link-resolution'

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
  token: string,
  signal: AbortSignal,
  computer: BotLinkComputerAnswer,
  current: () => boolean
): Promise<AccessRequestRedeemOutcome<{ botId: string; answer: BotLinkComputerAnswer['answer'] }>> {
  let botId: string
  try {
    const reply = accessRequestRedeem.interpret(
      await accessRequestRedeem.request(client, { token }, { signal })
    )
    if (!reply.accepted) {
      return { kind: 'failed' }
    }
    if (reply.value.kind !== 'redeemed') {
      return reply.value
    }
    botId = reply.value.botId
  } catch {
    return { kind: 'failed' }
  }
  const listed = computer.answer
  // The host has already spent the token. Only its own list can fill a stale discovery.
  if (signal.aborted || !current()) {
    return { kind: 'redeemed', botId, answer: { kind: 'unreachable' } }
  }
  if (listed.kind === 'bots' && listed.bots.some((bot) => bot.id === botId)) {
    return { kind: 'redeemed', botId, answer: listed }
  }
  const answer = await readHostBots(
    client,
    computer.key,
    { signal, timeoutMs: 5000, failWhenDisconnected: true, budgetSpansConnect: true },
    current
  )
  return {
    kind: 'redeemed',
    botId,
    answer: current() ? answer : { kind: 'unreachable' }
  }
}
