import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { PAIRED_READS_AT_ONCE } from '../../../../src/shared/bots/hosts/paired-host-read-limiter'
import { listedHostBotsEpoch, taskBotReads, queuedTaskBotReads } from '../core/host-bot-store'
import type { PhoneBot as Bot } from '../core/host-bots-operations'
import { botListEpoch, botRelayFeeds, readHostBots } from '../core/host-bots-read'
export type TaskBotComputer = { hostId: ExecutionHostId; hostKey: string; client: RpcClient }
export type TaskBotHost = TaskBotComputer & { label: string; online: boolean; bots: readonly Bot[] }
export const anyBotCanTakeTask = (hosts: readonly Pick<TaskBotHost, 'online' | 'bots'>[]) =>
  hosts.some((host) => host.online && host.bots.some((bot) => !bot.paused))
export type TaskReads = Map<string, { epoch: string; release: () => void }>
let active = 0
export function readTaskBotsOnce(host: TaskBotComputer, paired: RpcClient, held?: TaskReads) {
  const { hostId, hostKey, client } = host
  const feed = relayHostsFeed(paired)
  const epoch = botListEpoch(client, hostId, feed)
  const previous = held?.get(hostKey)
  if (previous?.epoch === epoch) {
    return
  }
  previous?.release()
  const prior = taskBotReads.get(hostKey)
  const claim = prior?.epoch === epoch ? prior : { epoch, readers: 0 }
  if (claim.unsupported || listedHostBotsEpoch(hostKey) === epoch) {
    return
  }
  const wanted = () => taskBotReads.get(hostKey) === claim
  const release = () => {
    held?.delete(hostKey)
    if (--claim.readers === 0 && !claim.unsupported && wanted()) {
      taskBotReads.delete(hostKey)
      queuedTaskBotReads.delete(hostKey)
    }
  }
  held?.set(hostKey, { epoch, release })
  if (claim.readers++) {
    return
  }
  taskBotReads.set(hostKey, claim)
  const read = async () => {
    const { kind } = await readHostBots(client, hostKey, undefined, wanted)
    claim.unsupported = kind === 'no-capability'
    if (!claim.unsupported && wanted()) {
      taskBotReads.delete(hostKey)
    }
  }
  if (hostId === 'local') {
    return read()
  }
  botRelayFeeds.set(client, feed)
  const start = () => {
    queuedTaskBotReads.delete(hostKey)
    active++
    return read().finally(() => {
      active--
      queuedTaskBotReads.values().next().value?.()
    })
  }
  return active < PAIRED_READS_AT_ONCE ? start() : void queuedTaskBotReads.set(hostKey, start)
}
