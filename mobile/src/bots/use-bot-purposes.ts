import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botClientId, hostBotsKey } from './host-bots-read'
import { useHostBotEdits } from './host-bot-store'
import { botRoster } from './bot-group-operations'

const NO_PURPOSES: ReadonlyMap<string, string> = new Map()

export async function readHostBotPurposes(client: RpcClient): Promise<ReadonlyMap<string, string>> {
  const epoch = hostConnectionEpoch(client)
  const outcome = await botRoster.request(client, { withoutChats: true })
  if (epoch !== hostConnectionEpoch(client)) {
    throw new ReadCrossedReconnectError()
  }
  const { bots } = botRoster.interpret(outcome)
  return new Map(bots.flatMap((bot) => (bot.specialty ? [[bot.id, bot.specialty]] : [])))
}

export const botPurposesQuery = defineHostQuery({
  family: 'bots.purposes',
  fetch: readHostBotPurposes,
  staleTime: 60_000,
  retry: false,
  signal: {
    events: ['botsChanged', 'relayHostsChanged'],
    floorMs: 3000,
    matches: (event, target, key, source) => {
      if (event.type === 'relayHostsChanged') {
        return target.exec !== LOCAL_EXECUTION_HOST_ID
      }
      if (source && key && key[4].clientId !== botClientId(source)) {
        return false
      }
      return (
        event.type === 'botsChanged' &&
        (!event.kinds ||
          event.kinds.some((kind) => kind === 'bot' || kind === 'settings' || kind === 'access'))
      )
    }
  }
})

export function useBotPurposes(
  client: RpcClient | null,
  pairedHostId: string | undefined,
  exec: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  active = true
): ReadonlyMap<string, string> {
  const enabled = active && client !== null && !!pairedHostId
  const edits = useHostBotEdits(hostBotsKey(pairedHostId ?? '', exec), enabled)
  const query = useHostQuery(
    botPurposesQuery,
    { hostId: pairedHostId ?? '', client },
    { exec },
    { clientId: client ? botClientId(client) : null, edits },
    { enabled, subscribed: enabled }
  )
  return query.data ?? NO_PURPOSES
}
