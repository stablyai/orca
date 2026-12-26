import { useLayoutEffect } from 'react'
import { doesBotNoticeAffectPurposes } from '../../../../src/shared/bots/core/bot-change-scope'
import { createPairedHostReadLimiter } from '../../../../src/shared/bots/hosts/paired-host-read-limiter'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { defineHostQuery, type HostQueryRead, useHostQuery } from '../../query/host-query'
import type { HostQueryParams, HostQueryTarget } from '../../query/host-query-key'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { hostConnectionEpoch } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botClientId } from '../core/host-bots-read'
import { BOT_PURPOSES_FAMILY } from '../core/host-bot-store'
import { botRoster } from '../bot-group-operations'

const NO_PURPOSES: ReadonlyMap<string, string> = new Map()
const activePurposes = new Map<string, number>()
const obsKey = (h: string, ex: string, id: number) => `${h}\0${ex}\0${id}`
const bumpObs = (k: string, d: number, n = (activePurposes.get(k) ?? 0) + d) =>
  void (n > 0 ? activePurposes.set(k, n) : activePurposes.delete(k))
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

export async function readHostBotPurposes(
  client: RpcClient,
  t?: HostQueryTarget,
  inp?: HostQueryParams,
  _p?: ReadonlyMap<string, string>,
  r?: HostQueryRead
): Promise<ReadonlyMap<string, string>> {
  const cid = inp?.clientId
  const k = r && !r.live && t && typeof cid === 'number' ? obsKey(r.hostId, t.exec, cid) : null
  const o = { priority: true, wanted: k ? () => (activePurposes.get(k) ?? 0) > 0 : undefined }
  const res = await mobileMentionReadLimiter.run(() => readHostBotPurposesRaw(client), o)
  if (!res) {
    throw new Error('Cancelled')
  }
  return res
}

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
  const key = enabled ? obsKey(pairedHostId, exec, botClientId(client)) : null
  useLayoutEffect(() => (key ? (bumpObs(key, 1), () => bumpObs(key, -1)) : undefined), [key])
  const query = useHostQuery(
    botPurposesQuery,
    { hostId: pairedHostId ?? '', client },
    { exec },
    { clientId: client ? botClientId(client) : null },
    { enabled, subscribed: enabled }
  )
  return query.data ?? NO_PURPOSES
}
