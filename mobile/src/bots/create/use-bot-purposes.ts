import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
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
import { useLastShownData } from '../../query/use-last-shown-data'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../worktree/execution-hosts/relay-hosts-feed'
import { botClientId, botListEpoch, botRelayFeed } from '../core/host-bots-read'
import { BOT_PURPOSES_FAMILY } from '../core/host-bot-store'
import { botRoster } from '../bot-group-operations'

const NO_PURPOSES: ReadonlyMap<string, string> = new Map()
const activePurposes = new Map<string, number>()
const purposeScope = (h: string, ex: string, id: number) => `${h}\0${ex}\0${id}`
const obsKey = (scope: string, epoch: HostQueryParams[string]) => `${scope}\0${epoch}`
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
  const k =
    r && !r.live && t && typeof cid === 'number'
      ? obsKey(purposeScope(r.hostId, t.exec, cid), inp?.epoch ?? null)
      : null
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

// A server return also fires the host-wide connection watcher. Only its new epoch needs a read.
const remotePurposesQuery = { ...botPurposesQuery, streamBacked: true }

function purposeFeed(client: RpcClient) {
  const paired = client.requestRoute?.(undefined)?.intermediary
  return paired ? relayHostsFeed(paired) : botRelayFeed(client)
}

export function botPurposeEpoch(client: RpcClient | null, exec: ExecutionHostId): string | null {
  return client && exec !== LOCAL_EXECUTION_HOST_ID
    ? botListEpoch(client, exec, purposeFeed(client))
    : null
}

export function useBotPurposes(
  client: RpcClient | null,
  pairedHostId: string | undefined,
  exec: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  active = true
): ReadonlyMap<string, string> {
  const enabled = active && client !== null && !!pairedHostId
  const remote = exec !== LOCAL_EXECUTION_HOST_ID
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!enabled || !remote) {
        return () => {}
      }
      const stopFeed = purposeFeed(client)?.observe(notify)
      const paired = client.requestRoute?.(undefined)?.intermediary ?? client
      const stopState = paired.onStateChange(notify)
      return () => {
        stopFeed?.()
        stopState()
      }
    },
    [client, enabled, remote]
  )
  const snapshot = () => botPurposeEpoch(client, exec)
  const epoch = useSyncExternalStore(subscribe, snapshot, snapshot)
  const clientId = client ? botClientId(client) : null
  const scope = enabled && clientId !== null ? purposeScope(pairedHostId, exec, clientId) : null
  const key = scope && obsKey(scope, epoch)
  useLayoutEffect(() => {
    if (!key) {
      return
    }
    bumpObs(key, 1)
    return () => bumpObs(key, -1)
  }, [key])
  const query = useHostQuery(
    remote ? remotePurposesQuery : botPurposesQuery,
    { hostId: pairedHostId ?? '', client },
    { exec },
    { clientId, epoch },
    { enabled, subscribed: enabled }
  )
  return useLastShownData(enabled ? query.data : undefined, scope) ?? NO_PURPOSES
}
