import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect } from 'react'
import { doesBotNoticeAffectPurposes } from '../../../../src/shared/bots/core/bot-change-scope'
import { createPairedHostReadLimiter } from '../../../../src/shared/bots/hosts/paired-host-read-limiter'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { defineHostQuery, type HostQueryRead, useHostQuery } from '../../query/host-query'
import {
  hostQueryKey,
  type HostQueryParams,
  type HostQueryTarget
} from '../../query/host-query-key'
import { ReadCrossedReconnectError } from '../../query/host-query-errors'
import { hostConnectionEpoch } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { botClientId, botRelayFeed } from '../core/host-bots-read'
import { BOT_PURPOSES_FAMILY } from '../core/host-bot-store'
import { botRoster } from '../bot-group-operations'

const NO_PURPOSES: ReadonlyMap<string, string> = new Map()
const activePurposes = new Map<string, number>()
const purposeEpochs = new WeakMap<ReadonlyMap<string, string>, string>()
const obsKey = (h: string, ex: string, id: number) => `${h}\0${ex}\0${id}`
const bumpObs = (k: string, d: number, n = (activePurposes.get(k) ?? 0) + d) =>
  void (n > 0 ? activePurposes.set(k, n) : activePurposes.delete(k))
export const mobileMentionReadLimiter = createPairedHostReadLimiter()

export async function readHostBotPurposesRaw(
  client: RpcClient,
  exec?: ExecutionHostId
): Promise<ReadonlyMap<string, string>> {
  const connection =
    exec && exec !== LOCAL_EXECUTION_HOST_ID ? purposeConnection(client, exec) : undefined
  const started = connection?.epoch()
  const epoch = hostConnectionEpoch(client)
  const outcome = await botRoster.request(client, { withoutChats: true })
  if (epoch !== hostConnectionEpoch(client) || connection?.epoch() !== started) {
    throw new ReadCrossedReconnectError()
  }
  const { bots } = botRoster.interpret(outcome)
  const data = new Map<string, string>(
    bots.flatMap((bot) => (bot.specialty ? [[bot.id, bot.specialty]] : []))
  )
  if (started !== undefined) {
    purposeEpochs.set(data, started)
  }
  return data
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
  const res = await mobileMentionReadLimiter.run(() => readHostBotPurposesRaw(client, t?.exec), o)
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
    events: ['botsChanged'],
    floorMs: 3000,
    matches: (event, _target, key, source) => {
      if (source && key && key[4].clientId !== botClientId(source)) {
        return false
      }
      return event.type === 'botsChanged' && doesBotNoticeAffectPurposes(event)
    }
  }
})

// A routed server return also triggers host-wide invalidation. Only refresh its own roster.
const remotePurposesQuery = { ...botPurposesQuery, streamBacked: true }

function purposeConnection(client: RpcClient, exec: ExecutionHostId) {
  const intermediary = client.requestRoute?.(undefined)?.intermediary
  const paired = intermediary ?? client
  const feed = intermediary ? relayHostsFeed(intermediary) : botRelayFeed(client)
  const epoch = () => `${hostConnectionEpoch(paired)}:${feed?.getServerReturns(exec)?.count ?? 0}`
  return { paired, feed, epoch }
}

export function useBotPurposes(
  client: RpcClient | null,
  pairedHostId: string | undefined,
  exec: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  active = true
): ReadonlyMap<string, string> {
  const enabled = active && client !== null && !!pairedHostId
  const remote = exec !== LOCAL_EXECUTION_HOST_ID
  const queryClient = useQueryClient()
  const clientId = client ? botClientId(client) : null
  const key = enabled && clientId !== null ? obsKey(pairedHostId, exec, clientId) : null
  useLayoutEffect(() => {
    if (!key) {
      return
    }
    bumpObs(key, 1)
    return () => bumpObs(key, -1)
  }, [key])
  const { data, refetch } = useHostQuery(
    remote ? remotePurposesQuery : botPurposesQuery,
    { hostId: pairedHostId ?? '', client },
    { exec },
    { clientId },
    { enabled, subscribed: enabled }
  )
  useEffect(() => {
    if (!enabled || !remote || !client || !pairedHostId || clientId === null) {
      return
    }
    const { paired, feed, epoch } = purposeConnection(client, exec)
    const queryKey = hostQueryKey(pairedHostId, BOT_PURPOSES_FAMILY, { exec }, { clientId })
    const cached = queryClient.getQueryData<ReadonlyMap<string, string>>(queryKey)
    let last = (cached && purposeEpochs.get(cached)) ?? epoch()
    let blockedAtReturns: number | null = null
    const refresh = () => {
      const current = epoch()
      if (current === last || paired.getState() !== 'connected') {
        return
      }
      const returns = feed?.getServerReturns(exec)?.count ?? 0
      if (blockedAtReturns !== null && returns === blockedAtReturns) {
        return
      }
      if (client !== paired && client.getState() !== 'connected') {
        if (feed?.getLastReadSnapshot()) {
          blockedAtReturns = returns
        }
        return
      }
      blockedAtReturns = null
      last = current
      void refetch({ cancelRefetch: false })
    }
    const onPairedState = () => {
      blockedAtReturns = null
      refresh()
    }
    refresh()
    const stopFeed = feed?.observe(refresh)
    const stopState = paired.onStateChange(onPairedState)
    return () => {
      stopFeed?.()
      stopState()
    }
  }, [queryClient, refetch, enabled, remote, client, pairedHostId, exec, clientId])
  return data ?? NO_PURPOSES
}
