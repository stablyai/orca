import {
  allListedHostBots,
  readAllListedHostBots,
  subscribeHostBots
} from '../bots/core/host-bot-store'
import { hostBotsKey, readHostBots } from '../bots/core/host-bots-read'
import { hostReadClient } from '../query/host-read-client'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClientContextValue } from '../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

export type ConnectedHosts = Pick<
  RpcClientContextValue,
  'getAllClients' | 'getKnownState' | 'subscribeHostState' | 'subscribeAllHosts'
>

/** Reads each computer's bots once a launch as it connects, for a launch that never opens the Feed. */
export function loadConnectedHostBots(hosts: ConnectedHosts): () => void {
  const loaded = new Set<string>()
  // One try per connection: a failed read waits for the next one.
  const triedEpochs = new WeakMap<RpcClient, string>()
  const hostStops = new Map<string, () => void>()

  const look = (hostId: string) => {
    const key = hostBotsKey(hostId)
    const client = hosts.getAllClients().find((entry) => entry.hostId === hostId)?.client
    // Another screen's read counts too, so its list being dropped brings a read of our own.
    if (readAllListedHostBots().has(key)) {
      loaded.add(hostId)
      return
    }
    if (!client || hosts.getKnownState(hostId) !== 'connected' || loaded.has(hostId)) {
      return
    }
    const epoch = hostConnectionEpoch(client)
    if (triedEpochs.get(client) === epoch) {
      return
    }
    triedEpochs.set(client, epoch)
    // The Feed's client and no options, so a Feed read already out is shared.
    void readHostBots(hostReadClient(client), key).then((read) => {
      if (read.kind === 'bots') {
        loaded.add(hostId)
      }
    })
  }
  const lookAtAll = () => {
    for (const { hostId } of hosts.getAllClients()) {
      if (!hostStops.has(hostId)) {
        hostStops.set(
          hostId,
          hosts.subscribeHostState(hostId, () => look(hostId))
        )
      }
      look(hostId)
    }
  }
  // Removal, revocation or a closed @ picker drops a listing; read that computer once more.
  const stopBots = subscribeHostBots(() => {
    const listed = allListedHostBots()
    for (const hostId of loaded) {
      if (!listed.has(hostBotsKey(hostId))) {
        loaded.delete(hostId)
        const client = hosts.getAllClients().find((entry) => entry.hostId === hostId)?.client
        void (client && triedEpochs.delete(client))
        look(hostId)
      }
    }
  })
  const stopHosts = hosts.subscribeAllHosts(lookAtAll)
  lookAtAll()
  return () => {
    stopBots()
    stopHosts()
    hostStops.forEach((stop) => stop())
  }
}
