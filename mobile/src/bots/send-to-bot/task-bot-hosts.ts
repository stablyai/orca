import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { createPairedHostReadLimiter } from '../../../../src/shared/bots/hosts/paired-host-read-limiter'
import { listedHostBotsEpoch, taskBotReads } from '../core/host-bot-store'
import type { PhoneBot } from '../core/host-bots-operations'
import { botListEpoch, botRelayFeeds, readHostBots } from '../core/host-bots-read'

export type TaskBotComputer = Pick<TaskBotHost, 'hostId' | 'hostKey' | 'client'>
export type TaskBotHost = {
  hostId: ExecutionHostId
  hostKey: string
  client: RpcClient
  label: string
  online: boolean
  bots: readonly PhoneBot[]
}

export function anyBotCanTakeTask(hosts: readonly Pick<TaskBotHost, 'online' | 'bots'>[]): boolean {
  return hosts.some((host) => host.online && host.bots.some((bot) => !bot.paused))
}

const pool = createPairedHostReadLimiter()

export async function readTaskBotsOnce(
  { hostId, hostKey, client }: TaskBotComputer,
  paired: RpcClient,
  releases: (() => void)[] = []
): Promise<void> {
  const feed = relayHostsFeed(paired)
  const local = hostId === 'local'
  if (!local) {
    botRelayFeeds.set(client, feed)
  }
  const epoch = botListEpoch(client, hostId, feed)
  const prior = taskBotReads.get(hostKey)
  if (listedHostBotsEpoch(hostKey) === epoch || (prior?.epoch === epoch && prior.unsupported)) {
    return
  }
  const claim = prior?.epoch === epoch ? prior : { epoch, readers: 0 }
  const wanted = () => taskBotReads.get(hostKey) === claim
  releases.push(() => {
    if (--claim.readers === 0 && !claim.unsupported && wanted()) {
      taskBotReads.delete(hostKey)
    }
  })
  if (claim.readers++) {
    return
  }
  taskBotReads.set(hostKey, claim)
  const read = () => readHostBots(client, hostKey, undefined, wanted)
  const result = await (local ? read() : pool.run(read, { wanted }))
  if (result?.kind === 'no-capability') {
    claim.unsupported = true
  } else if (wanted()) {
    taskBotReads.delete(hostKey)
  }
}
