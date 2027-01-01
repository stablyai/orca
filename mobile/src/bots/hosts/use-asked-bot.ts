import { useEffect } from 'react'
import type { BotRequestCard } from '#shared/bots/requests/bot-request-card'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY as RELAYS } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useAllListedHostBots } from '../core/host-bot-store'
import { hostBotsKey, readHostBots } from '../core/host-bots-read'
import type { PhoneBot } from '../core/host-bots-operations'

/** The bot a request to another computer went to: on that computer, by id or by the name a shared bot's
 *  card holds, else by its id on any. `relay` reads that computer's list when the phone holds none. */
export function useAskedBot(
  pairedHostId: string,
  relay: RpcClient | null,
  installationId: string,
  { toBotId, toBotName }: BotRequestCard
): PhoneBot | undefined {
  const askedHost = toRuntimeExecutionHostId(installationId)
  const key = hostBotsKey(pairedHostId, askedHost)
  const listed = useAllListedHostBots(true)
  const bot =
    listed.get(key)?.find((entry) => entry.id === toBotId || entry.name === toBotName) ??
    [...listed.values()].flat().find((entry) => entry.id === toBotId)
  const unlisted = !bot
  useEffect(() => {
    const client = relay && rpcClientForExecutionHost(relay, [RELAYS], askedHost)
    if (unlisted && client) {
      void readHostBots(client, key)
    }
  }, [unlisted, relay, askedHost, key])
  return bot
}
