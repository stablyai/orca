import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { listedHostBotsEpoch } from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'
import { botListEpoch, botRelayFeeds, readHostBots } from '../core/host-bots-read'

export type TaskBotComputer = {
  hostId: ExecutionHostId
  /** `hostBotsKey` of the computer. */
  hostKey: string
  client: RpcClient
}

/** A computer's bots as last read, and whether it answers now. */
export type TaskBotHost = TaskBotComputer & {
  label: string
  online: boolean
  bots: readonly PhoneBot[]
}

export function anyBotCanTakeTask(hosts: readonly Pick<TaskBotHost, 'online' | 'bots'>[]): boolean {
  return hosts.some((host) => host.online && host.bots.some((bot) => !bot.paused))
}

const askedEpochs = new Map<string, string>()

/** Lists a computer's bots at most once per connection, whatever it answers; only a failed read is
 *  tried again, on the next task opened. */
export async function readTaskBotsOnce(
  { hostId, hostKey, client }: TaskBotComputer,
  paired: RpcClient
): Promise<void> {
  const feed = relayHostsFeed(paired)
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    botRelayFeeds.set(client, feed)
  }
  const epoch = botListEpoch(client, hostId, feed)
  if (askedEpochs.get(hostKey) === epoch || listedHostBotsEpoch(hostKey) === epoch) {
    return
  }
  askedEpochs.set(hostKey, epoch)
  const read = await readHostBots(client, hostKey)
  if (read.kind === 'unreadable' && askedEpochs.get(hostKey) === epoch) {
    askedEpochs.delete(hostKey)
  }
}
