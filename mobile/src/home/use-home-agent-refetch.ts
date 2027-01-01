import { useCallback, useRef, type RefObject } from 'react'
import { notifyManager, useQueryClient, type QueryKey } from '@tanstack/react-query'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { closedThreadsQuery } from '../agents/threads/closed-threads-query'
import { activityBotItemsQuery } from '../activity/activity-bot-items-query'
import {
  homeWorktreeCountsKey,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'
import { hostQueryKey, hostScopeKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeBotsQuery } from './bots/home-bots-query'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

const AGENT_REFRESH_FAMILIES = [
  hostRepoCatalogQuery.family,
  homeWslHostsQuery.family,
  homeWslHostRowsQuery.family
] as const

/** A read after writes, `started` once none can join it. */
type WriteTurn = { started: boolean; closedToo: boolean; readonly done: Promise<void> }

const FEED_BOT_REFRESH_FAMILIES = [homeBotsQuery.family, activityBotItemsQuery.family] as const

/**
 * Re-reads one desktop's agents, or a host's it relays. A write's read is fresh, not one already out: that one
 * may predate the write it must carry. The cached rows stay its delta base, so the desktop answers with only
 * what changed. Pull to refresh joins a read already out instead, so it never cancels the one a write awaits.
 */
export function useHomeAgentRefetch(
  clientsRef: RefObject<readonly { hostId: string; client: RpcClient }[]>
) {
  const queryClient = useQueryClient()
  const refetch = useCallback(
    async (hostId: string, queryKey: QueryKey, cancelRefetch: boolean): Promise<void> => {
      const entry = clientsRef.current.find((candidate) => candidate.hostId === hostId)
      if (entry?.client.getState() !== 'connected') {
        return
      }
      const exact = queryKey[2] !== homeWslHostRowsQuery.family
      await queryClient
        .refetchQueries({ queryKey, exact }, { cancelRefetch, throwOnError: false })
        .catch(() => undefined)
      // Resolves once observers hold the answer, so the write's guess isn't dropped a frame early.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    },
    [clientsRef, queryClient]
  )
  const refetchHostAgents = useCallback(
    (hostId: string, cancelRefetch = true) =>
      refetch(hostId, homeWorktreeCountsKey(hostId), cancelRefetch),
    [refetch]
  )
  const refetchListed = useCallback(
    (hostId: string, executionHost: ExecutionHostId | undefined) =>
      executionHost
        ? refetch(
            hostId,
            hostQueryKey(
              hostId,
              homeWslHostRowsQuery.family,
              { exec: executionHost },
              NO_HOST_LIST_INPUT
            ),
            true
          )
        : refetchHostAgents(hostId),
    [refetch, refetchHostAgents]
  )
  // One read at a time after writes: starting another would cancel the one an earlier write waits for.
  const turns = useRef(new Map<string, WriteTurn>())
  const refetchWritten = useCallback(
    (hostId: string, executionHost: ExecutionHostId | undefined, closedToo: boolean) => {
      const place = JSON.stringify([hostId, executionHost])
      const before = turns.current.get(place)
      if (before && !before.started) {
        // A read yet to start will carry this write too.
        before.closedToo ||= closedToo
        return before.done
      }
      const read = async () => {
        turn.started = true
        if (turn.closedToo) {
          // First, so a thread whose tab just closed is listed there before its open row goes.
          const target = { exec: executionHost ?? LOCAL_EXECUTION_HOST_ID }
          const { family } = closedThreadsQuery
          const queryKey = hostQueryKey(hostId, family, target, NO_HOST_LIST_INPUT)
          // A first read still out would be joined, not started over, and may predate the write.
          await queryClient.cancelQueries({ queryKey, exact: true })
          await refetch(hostId, queryKey, true)
        }
        await refetchListed(hostId, executionHost)
      }
      const turn: WriteTurn = {
        started: false,
        closedToo,
        done: (before?.done ?? Promise.resolve()).then(read, read).finally(() => {
          if (turns.current.get(place) === turn) {
            turns.current.delete(place)
          }
        })
      }
      turns.current.set(place, turn)
      return turn.done
    },
    [queryClient, refetch, refetchListed]
  )
  const refetchWrittenAgents = useCallback(
    (hostId: string, executionHost?: ExecutionHostId) =>
      refetchWritten(hostId, executionHost, false),
    [refetchWritten]
  )
  const refetchThreads = useCallback(
    (hostId: string, executionHost?: ExecutionHostId) =>
      refetchWritten(hostId, executionHost, true),
    [refetchWritten]
  )
  const refresh = useCallback(
    async (options?: { hostId?: string | null; includeBots?: boolean }): Promise<void> => {
      const hostId = options?.hostId ?? null
      const targets =
        hostId === null
          ? clientsRef.current
          : clientsRef.current.filter((entry) => entry.hostId === hostId)
      const families = options?.includeBots
        ? [...AGENT_REFRESH_FAMILIES, ...FEED_BOT_REFRESH_FAMILIES]
        : AGENT_REFRESH_FAMILIES
      // Pull-to-refresh redials hosts that are down (restarting backoff), never one mid-dial.
      for (const entry of targets) {
        const state = entry.client.getState()
        if (state === 'disconnected' || state === 'reconnecting') {
          entry.client.notifyForeground('app-resume')
        }
      }
      await Promise.all(
        targets.map(async (entry) => {
          if (entry.client.getState() !== 'connected') {
            return
          }
          // Not waited for: a stalled computer behind this one would hold the spinner.
          void queryClient.refetchQueries(
            {
              queryKey: [...hostScopeKey(entry.hostId), closedThreadsQuery.family],
              type: 'active'
            },
            { cancelRefetch: false, throwOnError: false }
          )
          // Recover missed notifications and failed reads only for lists on screen.
          await Promise.all([
            refetchHostAgents(entry.hostId, false),
            ...families.map((family) =>
              queryClient.refetchQueries(
                { queryKey: [...hostScopeKey(entry.hostId), family], type: 'active' },
                { cancelRefetch: false, throwOnError: false }
              )
            )
          ])
        })
      )
    },
    [clientsRef, queryClient, refetchHostAgents]
  )
  const refreshAgents = useCallback((hostId?: string | null) => refresh({ hostId }), [refresh])
  const refreshFeed = useCallback(async (): Promise<void> => {
    // Mark unobserved past-cap bot-item entries stale; refresh refetches active ones.
    await queryClient.invalidateQueries({
      queryKey: ['orca'],
      predicate: ({ queryKey }) => queryKey[2] === activityBotItemsQuery.family,
      type: 'inactive',
      refetchType: 'none'
    })
    await refresh({ includeBots: true })
  }, [queryClient, refresh])
  return { refreshAgents, refreshFeed, refetchWrittenAgents, refetchThreads }
}
