import { doesBotNoticeAffectPurposes } from '../../../src/shared/bots/bot-change-scope'
import { createPairedHostReadLimiter } from '../../../src/shared/bots/paired-host-read-limiter'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botClientId } from './host-bots-read'
import { BOT_PURPOSES_FAMILY } from './host-bot-store'
import { botRoster } from './bot-group-operations'

const NO_PURPOSES: ReadonlyMap<string, string> = new Map()
export const mobileMentionReadLimiter = createPairedHostReadLimiter()

export async function readHostBotPurposesRaw(
  client: RpcClient
): Promise<ReadonlyMap<string, string>> {
  const epoch = hostConnectionEpoch(client)
  const outcome = await botRoster.request(client, { withoutChats: true })
  if (epoch !== hostConnectionEpoch(client)) {
    throw new ReadCrossedReconnectError()
  }
  const { bots } = botRoster.interpret(outcome)
  return new Map(bots.flatMap((bot) => (bot.specialty ? [[bot.id, bot.specialty]] : [])))
}

export const readHostBotPurposes = (client: RpcClient): Promise<ReadonlyMap<string, string>> =>
  mobileMentionReadLimiter.run(() => readHostBotPurposesRaw(client), { priority: true })

export const botPurposesQuery = defineHostQuery({
  family: BOT_PURPOSES_FAMILY,
  fetch: readHostBotPurposes,
  staleTime: 60_000,
  retry: (failureCount, error) => failureCount < 1 && error instanceof ReadCrossedReconnectError,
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
      return event.type === 'botsChanged' && doesBotNoticeAffectPurposes(event)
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
  const query = useHostQuery(
    botPurposesQuery,
    { hostId: pairedHostId ?? '', client },
    { exec },
    { clientId: client ? botClientId(client) : null },
    { enabled, subscribed: enabled }
  )
  return query.data ?? NO_PURPOSES
}
