import type { RpcMethodName } from '../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { stampBotGroupHost } from './bot-group-catalog-snapshot'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { botTarget, callBotRpc, type BotOnHost } from './bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/**
 * A group call whose answer carries the group. The host stores `local` for its own groups, which
 * on a paired server names this computer instead, so the answer is stamped with the host it came
 * from and every later call about the group goes back there.
 */
export async function callBotGroupRpc<TResult extends { group: BotGroup }>(
  host: BotOnHost,
  method: RpcMethodName,
  params: unknown
): Promise<TResult> {
  const result = await callBotRpc<TResult>(host, method, params)
  return { ...result, group: stampBotGroupHost(host.hostId, result.group) }
}

/** Makes a group once, even when the host's reply is lost. */
export async function createBotGroup(host: BotOnHost, roster: object): Promise<BotGroup> {
  const { group } = await callRememberedRuntimeWrite<RpcResultByMethod['bots.groups.create']>(
    botTarget(host),
    'bots.groups.create',
    roster
  )
  return stampBotGroupHost(host.hostId, group)
}
