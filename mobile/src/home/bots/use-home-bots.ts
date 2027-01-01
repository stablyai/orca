import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  hashKey,
  useQueries,
  type QueryObserverResult,
  type QueryState
} from '@tanstack/react-query'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { useSignInKey } from '../../account/computers/use-account-computers'
import { useDirectPairingInstallations } from '../../host-descriptors/direct-pairing-installations'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { hostObserverOptions } from '../../query/host-query'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import {
  compareHomeBotRows,
  homeBotRows,
  reuseUnchangedHomeBotRows,
  type HomeBots,
  type HomeBotRowsInput
} from './home-bot-rows'
import { useHomeSharedAgentRows } from './use-home-shared-agent-rows'
import { botsListScope } from './use-settled-bots-list'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import {
  homeBotsQuery,
  homeRelayedBotGroupsQuery,
  type HomeComputerBots,
  type HomeRelayedBotGroups
} from './home-bots-query'
import { homeBotOwnWorkQuery, type HomeBotOwnWork } from './home-bot-own-work-query'
import { mergeHomeRelayedBotGroups, selectHomeRelayedGroupTargets } from './home-relayed-bot-groups'
import type { KeptComputerBots } from '../../bots/hosts/kept-computer-bots'
import {
  foldKeptHomeComputer,
  hydrateKeptHomeComputers,
  keptHomeComputers,
  subscribeKeptHomeComputers
} from './kept-home-computers'

// A read that failed and isn't retrying ends that computer's first listing.
const combine = (results: QueryObserverResult<HomeComputerBots>[]) => ({
  data: results.map((result) => result.data),
  failed: results.map(
    (result) =>
      result.isError && result.fetchStatus === 'idle' && !isHostNotConnectedError(result.error)
  )
})
const combineOwnWork = (results: QueryObserverResult<HomeBotOwnWork | null>[]) =>
  results.map((result) => result.data ?? null)

const combineRelayedGroups = (results: QueryObserverResult<HomeRelayedBotGroups>[]) =>
  results.map((result) => result.data)

/** Home's bots: one read per paired computer, each computer's last answers kept, and the rows. */
export function useHomeBots(args: {
  homeHosts: readonly { hostId: string; client: RpcClient | null }[]
  /** The phone is still connecting to its first computer, so an empty list says nothing. */
  connecting: boolean
  /** Paired computers in Home's order. */
  hosts: readonly { id: string; name: string }[]
  hostStates: Readonly<Record<string, ConnectionState>>
  unreachableHosts: ReadonlySet<string>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  now: number
  subscribed: boolean
  /** Whether a read from then still says how its computer is; any older one is kept, not live. */
  isLive: (hostId: string, readAt: number) => boolean
}) {
  const { homeHosts, hosts, hostStates, unreachableHosts, worktreeInfo, now, subscribed, isLive } =
    args
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const queries = useMemo(
    () =>
      homeHosts.map((host) => ({
        ...hostObserverOptions(
          homeBotsQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        // A snooze can end without a botsChanged notice, even when no bot currently has a badge.
        refetchInterval: ({ state }: { state: QueryState<HomeComputerBots> }) => {
          if (!state.data || state.status === 'error') {
            return false
          }
          let delay = Infinity
          for (const { answer } of state.data.answers) {
            if (answer.kind === 'bots' && answer.needsYouChangeInMs !== undefined) {
              delay = Math.min(delay, answer.needsYouChangeInMs)
            } else if (answer.kind === 'unreadable') {
              // No notice says when it can be read: soon at launch, then once a minute.
              delay = Math.min(delay, 60_000, 2000 * 2 ** state.dataUpdateCount)
            }
          }
          return Number.isFinite(delay)
            ? Math.min(2 ** 31 - 1, Math.max(3000, state.data.readAt + delay + 1000 - Date.now()))
            : false
        }
      })),
    [homeHosts]
  )
  const { data: results, failed } = useQueries({ queries, combine, subscribed })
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
  const { rawReads, fresh } = useMemo(() => {
    const byHost: Record<string, HomeComputerBots | undefined> = {}
    const current = new Set<string>()
    homeHosts.forEach(({ hostId, client }, at) => {
      const read = results[at]
      byHost[hostId] = read
      if (read && client && hostStates[hostId] === 'connected' && isLive(hostId, read.readAt)) {
        current.add(hostId)
      }
    })
    return { rawReads: byHost, fresh: current }
  }, [homeHosts, results, hostStates, isLive])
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
  // Every computer's first listing is in: a kept copy, a fresh answer, or one that can't come.
  const firstListed =
    !args.connecting &&
    homeHosts.every(
      ({ hostId }, at) =>
        hydrated.has(hostId) &&
        (kept[hostId] !== undefined ||
          fresh.has(hostId) ||
          unreachableHosts.has(hostId) ||
          failed[at] === true)
    )
  // Every computer has said all it will for now: its bots with their agents, a failure, or out of reach.
  const settled =
    !args.connecting &&
    homeHosts.every(
      ({ hostId }, at) =>
        unreachableHosts.has(hostId) ||
        failed[at] === true ||
        (fresh.has(hostId) &&
          hydrated.has(hostId) &&
          (worktreeInfo[hostId]?.agents !== undefined ||
            worktreeInfo[hostId]?.catalogUnavailable === true))
    )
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
  const pairings = useDirectPairingInstallations()
  const hostsWithInstallations = useMemo(() => {
    const runtimesByInstall = new Map<string, Set<string>>()
    for (const host of hosts) {
      const pairing = pairings.get(host.id)
      if (pairing?.runtimeId && pairing.installationId) {
        const set = runtimesByInstall.get(pairing.installationId) ?? new Set<string>()
        set.add(pairing.runtimeId)
        runtimesByInstall.set(pairing.installationId, set)
      }
    }
    return hosts.map((host) => {
      const installationId = pairings.get(host.id)?.installationId
      return installationId && (runtimesByInstall.get(installationId)?.size ?? 0) <= 1
        ? { ...host, installationId }
        : host
    })
  }, [hosts, pairings])
  type BotsCache = {
    input: Omit<HomeBotRowsInput, 'now'>
    computedAt: number
    result: HomeBots
  }
  const botsCacheRef = useRef<BotsCache | null>(null)
  const botsInput = useMemo<Omit<HomeBotRowsInput, 'now'>>(
    () => ({
      hosts: hostsWithInstallations,
      hostStates,
      unreachableHosts,
      botsByHost: reads,
      ownWorkByHost,
      freshHosts: fresh,
      kept,
      hydrated,
      worktreeInfo,
      t,
      intlLocale
    }),
    [
      hostsWithInstallations,
      hostStates,
      unreachableHosts,
      reads,
      ownWorkByHost,
      fresh,
      kept,
      hydrated,
      worktreeInfo,
      t,
      intlLocale
    ]
  )
  const botsEntry = useMemo((): BotsCache => {
    const prev = botsCacheRef.current
    if (
      prev &&
      prev.input === botsInput &&
      now >= prev.computedAt &&
      now < prev.result.nextTimeChangeAt
    ) {
      return prev
    }
    const next = homeBotRows({ ...botsInput, now })
    const rows = prev ? reuseUnchangedHomeBotRows(prev.result.rows, next.rows) : next.rows
    const result: HomeBots =
      rows === next.rows ? next : { ...next, rows, folderSource: { ...next.folderSource, rows } }
    return { input: botsInput, computedAt: now, result }
  }, [botsInput, now])
  useLayoutEffect(() => {
    botsCacheRef.current = botsEntry
  }, [botsEntry])
  const bots = botsEntry.result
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
  const signInKey = useSignInKey()
  const scope = useMemo(
    () =>
      botsListScope(
        signInKey,
        hostIds.map((id) => ({ id, generation: records.get(id)?.generation })),
        shared.map((row) => row.key)
      ),
    [signInKey, hostIds, records, shared]
  )
  const listed = useMemo(
    () => ({
      ...bots,
      rows: shared.length === 0 ? bots.rows : [...bots.rows, ...shared].sort(compareHomeBotRows),
      firstListed,
      settled,
      scope
    }),
    [bots, shared, firstListed, settled, scope]
  )
  return listed
}
