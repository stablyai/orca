import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { hashKey, useQueries, type QueryObserverResult } from '@tanstack/react-query'
import {
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery
} from '../../host-screen/catalog/host-list-queries'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { hostObserverOptions } from '../../query/host-query'
import { connectionHostStatus, hostConnectionEpoch } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { compareHomeBotRows, homeBotRows } from './home-bot-rows'
import { useHomeSharedAgentRows } from './use-home-shared-agent-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  homeBotsQuery,
  homeRelayedBotGroupsQuery,
  type HomeComputerBots,
  type HomeRelayedBotGroups
} from './home-bots-query'
import { homeBotOwnWorkQuery, type HomeBotOwnWork } from './home-bot-own-work-query'
import { mergeHomeRelayedBotGroups, selectHomeRelayedGroupTargets } from './home-relayed-bot-groups'
import type { KeptComputerBots } from '../../bots/kept-computer-bots'
import {
  foldKeptHomeComputer,
  hydrateKeptHomeComputers,
  keptHomeComputers,
  subscribeKeptHomeComputers
} from './kept-home-computers'

const combine = (results: QueryObserverResult<HomeComputerBots>[]) =>
  results.map((result) => result.data)
const combineOwnWork = (results: QueryObserverResult<HomeBotOwnWork | null>[]) =>
  results.map((result) => result.data ?? null)

const combineRelayedGroups = (results: QueryObserverResult<HomeRelayedBotGroups>[]) =>
  results.map((result) => result.data)

/** Home's bots: one read per paired computer, each computer's last answers kept, and the rows. */
export function useHomeBots(args: {
  homeHosts: readonly { hostId: string; client: RpcClient | null }[]
  /** Paired computers in Home's order. */
  hosts: readonly { id: string; name: string }[]
  hostStates: Readonly<Record<string, ConnectionState>>
  unreachableHosts: ReadonlySet<string>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  now: number
  subscribed: boolean
}) {
  const { homeHosts, hosts, hostStates, unreachableHosts, worktreeInfo, now, subscribed } = args
  const t = useMobileTranslation()
  const queries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeBotsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  const results = useQueries({ queries, combine, subscribed })
  // Each computer's own agents' chats and other people's work, re-read on its own changes (workers too).
  const ownWorkQueries = useMemo(
    () =>
      homeHosts.map((host) =>
        hostObserverOptions(
          homeBotOwnWorkQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [homeHosts]
  )
  const ownWorkResults = useQueries({
    queries: ownWorkQueries,
    combine: combineOwnWork,
    subscribed
  })
  const ownWorkByHost = useMemo(
    () =>
      Object.fromEntries(
        homeHosts.flatMap(({ hostId }, at) => {
          const read = ownWorkResults[at]
          return read ? [[hostId, read]] : []
        })
      ),
    [homeHosts, ownWorkResults]
  )
  // A read is live only on the connection it came over; one from before a reconnect is kept, not live.
  const { rawReads, fresh } = useMemo(() => {
    const byHost: Record<string, HomeComputerBots | undefined> = {}
    const current = new Set<string>()
    homeHosts.forEach(({ hostId, client }, at) => {
      const read = results[at]
      byHost[hostId] = read
      if (
        read &&
        client &&
        hostStates[hostId] === 'connected' &&
        read.epoch === hostConnectionEpoch(client)
      ) {
        current.add(hostId)
      }
    })
    return { rawReads: byHost, fresh: current }
  }, [homeHosts, results, hostStates])
  const serverRowQueries = useMemo(
    () =>
      homeHosts.map(({ hostId, client }) => ({
        ...hostObserverOptions(
          hostServerWorkspacesQuery,
          client,
          hostId,
          HOST_LIST_TARGET,
          hostServerWorkspacesInput(
            client ? (connectionHostStatus(client)?.status.capabilities ?? null) : null
          )
        ),
        enabled:
          fresh.has(hostId) &&
          rawReads[hostId]?.answers.some(
            ({ executionHost, answer }) =>
              executionHost !== LOCAL_EXECUTION_HOST_ID &&
              answer.kind === 'bots' &&
              answer.enabled &&
              answer.bots.length > 0
          ) === true,
        refetchInterval: HOST_LIST_POLL_MS
      })),
    [homeHosts, fresh, rawReads]
  )
  const serverRowsByHost = useQueries({
    queries: serverRowQueries,
    subscribed,
    combine: useCallback(
      (results: QueryObserverResult<ServerWorkspaces>[]) =>
        Object.fromEntries(
          homeHosts.flatMap(({ hostId, client }, at) => {
            const read = results[at]
            const connectedAt = client?.getLastConnectedAt()
            return read?.data && connectedAt != null && read.dataUpdatedAt >= connectedAt
              ? [[hostId, read.data.worktrees]]
              : []
          })
        ),
      [homeHosts]
    )
  })
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const records = useSyncExternalStore(subscribeKeptHomeComputers, keptHomeComputers)
  // Each computer's device copy is read once per generation; a dropped record is read again.
  useEffect(() => hydrateKeptHomeComputers(hostIds), [hostIds, records])
  const { kept, hydrated } = useMemo(() => {
    const byHost: Record<string, KeptComputerBots> = {}
    const done = new Set<string>()
    for (const id of hostIds) {
      const record = records.get(id)
      if (record && record.hydration !== 'reading') {
        done.add(id)
        if (record.kept) {
          byHost[id] = record.kept
        }
      }
    }
    return { kept: byHost, hydrated: done }
  }, [hostIds, records])
  const computedRelayedTargets = useMemo(
    () =>
      selectHomeRelayedGroupTargets({
        hosts,
        hostStates,
        unreachableHosts,
        botsByHost: rawReads,
        freshHosts: fresh,
        kept,
        hydrated
      }),
    [hosts, hostStates, unreachableHosts, rawReads, fresh, kept, hydrated]
  )
  // Keep target identity stable across kept-store folds so merged reads settle without re-folding.
  const relayedTargets = useKeptByKey(hashKey(computedRelayedTargets), computedRelayedTargets)
  const relayedGroupQueries = useMemo(() => {
    const clientsByHost = new Map(homeHosts.map((host) => [host.hostId, host.client]))
    return relayedTargets.map((target) =>
      hostObserverOptions(
        homeRelayedBotGroupsQuery,
        clientsByHost.get(target.pairedHostId) ?? null,
        target.pairedHostId,
        { exec: target.executionHost },
        NO_HOST_LIST_INPUT
      )
    )
  }, [relayedTargets, homeHosts])
  const relayedGroupResults = useQueries({
    queries: relayedGroupQueries,
    combine: combineRelayedGroups,
    subscribed
  })
  const reads = useMemo(
    () =>
      mergeHomeRelayedBotGroups({
        reads: rawReads,
        freshHosts: fresh,
        targets: relayedTargets,
        results: relayedGroupResults
      }),
    [rawReads, fresh, relayedTargets, relayedGroupResults]
  )
  const bots = useMemo(
    () =>
      homeBotRows({
        hosts,
        hostStates,
        unreachableHosts,
        botsByHost: reads,
        ownWorkByHost,
        freshHosts: fresh,
        kept,
        hydrated,
        worktreeInfo,
        serverRowsByHost,
        now,
        t
      }),
    [
      hosts,
      hostStates,
      unreachableHosts,
      reads,
      ownWorkByHost,
      fresh,
      kept,
      hydrated,
      worktreeInfo,
      serverRowsByHost,
      now,
      t
    ]
  )
  // Folds each live read into its computer's record; the record skips a read it already holds. Only a
  // shown Home folds: a hidden one's reads are frozen, and two Homes folding different reads never settle.
  useEffect(() => {
    if (!subscribed) {
      return
    }
    for (const hostId of fresh) {
      const read = reads[hostId]
      if (read && hydrated.has(hostId)) {
        foldKeptHomeComputer(hostId, read, bots.activityByHost.get(hostId) ?? {})
      }
    }
  }, [subscribed, fresh, reads, hydrated, bots.activityByHost])
  // Agents shared with a computer's account list among its own, by the same order.
  const botsReadAt = useMemo(
    () => Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, read?.readAt])),
    [reads]
  )
  const shared = useHomeSharedAgentRows(homeHosts, hostStates, botsReadAt)
  const listed = useMemo(
    () =>
      shared.length === 0
        ? bots
        : { ...bots, rows: [...bots.rows, ...shared].sort(compareHomeBotRows) },
    [bots, shared]
  )
  return { bots: listed, botsByHost: reads }
}
