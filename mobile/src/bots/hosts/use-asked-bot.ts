import { useEffect } from 'react'
import type { BotRequestCard } from '#shared/bots/requests/bot-request-card'
import { findAskedBot } from '#shared/bots/requests/asked-bot'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY as RELAYS } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { listedHostBotsEpoch, useAllListedHostBots } from '../core/host-bot-store'
import { botListEpoch, botRelayFeed, hostBotsKey, readHostBots } from '../core/host-bots-read'
import type { PhoneBot } from '../core/host-bots-operations'

// Each computer's read still out, or the last that failed, by its connection: every card shares it.
const reads = new Map<string, string>()

/** The bot a request to another computer went to, as this phone lists it. `relay` reads that computer's
 *  list, once per connection, when the phone holds no such bot. */
export function useAskedBot(
  pairedHostId: string,
  relay: RpcClient | null,
  installationId: string,
  card: BotRequestCard
): PhoneBot | undefined {
  const askedHost = toRuntimeExecutionHostId(installationId)
  const key = hostBotsKey(pairedHostId, askedHost)
  const listed = useAllListedHostBots(true)
  const bot = findAskedBot(card, listed.get(key) ?? [], [...listed.values()].flat())
  const unlisted = !bot
  useEffect(() => {
    const client = relay && rpcClientForExecutionHost(relay, [RELAYS], askedHost)
    if (!unlisted || !client) {
      return
    }
    const epoch = botListEpoch(client, askedHost, botRelayFeed(client))
    if (reads.get(key) === epoch || listedHostBotsEpoch(key) === epoch) {
      return
    }
    reads.set(key, epoch)
    void readHostBots(client, key).then((read) => read.kind === 'bots' && reads.delete(key))
  }, [unlisted, relay, askedHost, key])
  return bot
}
