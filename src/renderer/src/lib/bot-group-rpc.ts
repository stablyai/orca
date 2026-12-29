import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { stampBotGroupHost } from './bot-group-catalog-snapshot'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { botTarget, callBotRpc, type BotOnHost } from './bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'

type BotGroupReplyMethod =
  | 'bots.groups.newThread'
  | 'bots.groups.read'
  | 'bots.groups.renameThread'
  | 'bots.groups.update'

/**
 * A group call whose answer carries the group. The host stores `local` for its own groups, which
 * on a paired server names this computer instead, so the answer is stamped with the host it came
 * from and every later call about the group goes back there.
 */
export async function callBotGroupRpc<Method extends BotGroupReplyMethod>(
  host: BotOnHost,
  method: Method,
  params: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]> {
  const result = await callBotRpc(host, method, params)
  return { ...result, group: stampBotGroupHost(host.hostId, result.group) }
}

/** Makes a group once, even when the host's reply is lost. */
export async function createBotGroup(
  host: BotOnHost,
  roster: Omit<RpcSendParams<'bots.groups.create'>, 'clientWriteId'>
): Promise<BotGroup> {
  const { group } = await callRememberedRuntimeWrite<RpcResultByMethod['bots.groups.create']>(
    botTarget(host),
    'bots.groups.create',
    roster
  )
  return stampBotGroupHost(host.hostId, group)
}
