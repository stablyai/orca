// Makes a bot on a host; it answers stamped with that host, so calls about it go there.
import type { Bot } from '../../../shared/bot-types'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostTarget } from './bot-hosts'
import { stampBotHost } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { notifyBotSquadAssignmentSkipped, type SquadNotice } from './bot-squad-assignment-notice'

type BotRpcOptions = Parameters<typeof callRuntimeRpc>[3]

/** Makes the bot on `hostId`; it answers stamped with that host, so calls about it go there. */
export async function createBot(
  hostId: ExecutionHostId,
  params: BotCreateParams,
  options?: BotRpcOptions
): Promise<Bot> {
  const target = botHostTarget(hostId)
  const { bot, squadAssignmentSkipped, squadName } = await callRuntimeRpc<
    { bot: Bot } & SquadNotice
  >(target, 'bots.create', params, options)
  if (squadAssignmentSkipped) {
    notifyBotSquadAssignmentSkipped(squadAssignmentSkipped, squadName)
  }
  await refreshBotHost(hostId)
  return stampBotHost(hostId, bot)
}
