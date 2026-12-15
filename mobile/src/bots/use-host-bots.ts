import { useEffect, useMemo, useRef, useState } from 'react'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { shownHostBotListings, type HostBotListing } from './host-bot-listing'
import { hostBotsKey } from './host-bots-read'
import type { ListingTarget } from './host-bot-listing-read'
import { HOST_REFRESH_FALLBACK_MS } from '../worktree/execution-hosts/host-worktree-refresh'
import { useKeptServerBotListings } from './use-kept-server-bot-listings'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useKeptByKey } from '../hooks/use-kept-by-key'
import {
  firstReadOutcomeKey,
  retainFirstReadOutcomes,
  startBotListingReads,
  summarizeFirstReadProgress,
  withFirstReadOutcome,
  type BotListingReads,
  type HostBotFirstReadOutcome
} from './host-bot-first-reads'

const NO_LISTINGS: readonly HostBotListing[] = []
const NO_OUTCOMES: ReadonlyMap<string, HostBotFirstReadOutcome> = new Map()
const NO_KEYS: ReadonlySet<string> = new Set()

export type HostBotsResult = {
  listings: readonly HostBotListing[]
  /** Any active target's first read is still pending or auto-retrying, or a confirmed down server is hydrating from disk. */
  pending: boolean
  /** Paired host answered with 0 bots and 0 groups. */
  localConfirmedEmpty: boolean
  /** Paired host confirmed Bots are switched off. */
  botsOff: boolean
}

/** Each host's bots for its list: the paired host's, and every relayed server's, as `shownHostBotListings` keeps them. */
export function useHostBots(args: {
  client: RpcClient | null
  /** The paired host's route id; each host's bots are kept under it for every screen. */
  pairedHostId: string | undefined
  connState: ConnectionState
  hostCapabilities: readonly string[]
  hostLabel: string
  serverHosts: readonly MobileRelayHost[]
  /** Current connection's confirmed relay hosts snapshot; null until discovery confirms. */
  confirmedServerHosts?: readonly MobileRelayHost[] | null
  /** Names every row, so it changes when a workspace or folder comes or goes, as a bot or its work may have. */
  rowsKey: string
  /** Changes on a reconnect and the foreground: every host re-reads. */
  changeKey: number
  /** Changes on the paired host's botsChanged, which speaks for its own bots: only it re-reads. */
  pairedChangeKey: number
  /** Changes with `pairedChangeKey` when that change may touch its bots' chats or threads: only
   *  then does it re-read their thread links and side chats. */
  pairedThreadsKey?: number
  /** Changes with `pairedChangeKey` when that change may move whose work is whose (chats, threads or
   *  workers): only then does it re-read `bots.chats.own`. */
  pairedOwnWorkKey?: number
  /** Incremented by pull-to-refresh so failed first-read targets retry even when worktree IDs are unchanged. */
  refreshGeneration?: number
  /** True while a kept-mounted sidebar is hidden: stops timers and reads while preserving listings. */
  paused?: boolean
}): HostBotsResult {
  const t = useMobileTranslation()
  const {
    client,
    pairedHostId,
    connState,
    hostCapabilities,
    hostLabel,
    serverHosts,
    confirmedServerHosts,
    rowsKey,
    changeKey,
    pairedChangeKey,
    pairedThreadsKey = 0,
    pairedOwnWorkKey = pairedThreadsKey,
    refreshGeneration = 0,
    paused = false
  } = args
  const [listings, setListings] = useState<readonly HostBotListing[]>(NO_LISTINGS)
  // Another paired computer's screen starts from nothing; a disconnect keeps the last read.
  const [listedFor, setListedFor] = useState(pairedHostId)
  if (listedFor !== pairedHostId) {
    setListedFor(pairedHostId)
    setListings(NO_LISTINGS)
  }
  const [groupsUnread, setGroupsUnread] = useState(false)
  const [groupsRetry, setGroupsRetry] = useState(0)
  const reads = useRef<BotListingReads | null>(null)
  const effectiveServerHosts =
    confirmedServerHosts !== undefined && confirmedServerHosts !== null
      ? confirmedServerHosts
      : serverHosts
  const readyServers = effectiveServerHosts.filter((host) => host.relay === 'ready')
  const serversKey = readyServers
    .map((host) => `${host.hostId}\n${host.label}\n${host.installationId ?? ''}`)
    .join('\n')
  // serversKey stands for the ready servers, whose array changes on every health update.
  const keptServers = useKeptByKey(serversKey, readyServers)
  const connected = connState === 'connected'
  const targets = useMemo((): { local: ListingTarget | null; servers: ListingTarget[] } => {
    if (paused || !client || !pairedHostId || !connected) {
      return { local: null, servers: [] }
    }
    const local: ListingTarget = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel,
      client,
      key: hostBotsKey(pairedHostId),
      // Its own build decides (bots.create.v1, read with its bots); nothing relays it.
      relaysCreate: true
    }
    const relaysCreate = hostCapabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY)
    const servers = keptServers.flatMap((host) => {
      const scoped = rpcClientForExecutionHost(client, hostCapabilities, host.hostId)
      return scoped
        ? [
            {
              hostId: host.hostId,
              hostLabel: host.label,
              client: scoped,
              key: hostBotsKey(pairedHostId, host.hostId),
              relaysCreate,
              ...(host.installationId ? { installationId: host.installationId } : {})
            }
          ]
        : []
    })
    return { local, servers }
  }, [paused, client, pairedHostId, connected, hostCapabilities, hostLabel, keptServers])

  const allTargets = useMemo(
    () => [...(targets.local ? [targets.local] : []), ...targets.servers],
    [targets]
  )
  const activeOutcomeKeys = useMemo(() => {
    if (!pairedHostId || !connected || allTargets.length === 0) {
      return NO_KEYS
    }
    return new Set(
      allTargets.map((target) =>
        firstReadOutcomeKey(pairedHostId, target.hostId, target.installationId)
      )
    )
  }, [pairedHostId, connected, allTargets])

  const [firstOutcomes, setFirstOutcomes] =
    useState<ReadonlyMap<string, HostBotFirstReadOutcome>>(NO_OUTCOMES)
  const [outcomeScope, setOutcomeScope] = useState(() => ({ pairedHostId, client, connected }))
  if (
    outcomeScope.pairedHostId !== pairedHostId ||
    outcomeScope.client !== client ||
    outcomeScope.connected !== connected
  ) {
    setOutcomeScope({ pairedHostId, client, connected })
    if (firstOutcomes.size > 0) {
      setFirstOutcomes(NO_OUTCOMES)
    }
  } else if (!paused && connected && firstOutcomes.size > 0) {
    const retained = retainFirstReadOutcomes(firstOutcomes, activeOutcomeKeys)
    if (retained !== firstOutcomes) {
      setFirstOutcomes(retained)
    }
  }

  const [handledRefreshGen, setHandledRefreshGen] = useState(refreshGeneration)
  const [retryRequest, setRetryRequest] = useState<{
    generation: number
    hostIds: readonly ExecutionHostId[]
  } | null>(null)
  if (refreshGeneration !== handledRefreshGen) {
    setHandledRefreshGen(refreshGeneration)
    if (pairedHostId && connected && !paused) {
      const failedTargets = allTargets.filter(
        (target) =>
          firstOutcomes.get(
            firstReadOutcomeKey(pairedHostId, target.hostId, target.installationId)
          ) === 'failed'
      )
      if (failedTargets.length > 0) {
        const next = new Map(firstOutcomes)
        for (const target of failedTargets) {
          next.delete(firstReadOutcomeKey(pairedHostId, target.hostId, target.installationId))
        }
        setFirstOutcomes(next)
        setRetryRequest({
          generation: refreshGeneration,
          hostIds: failedTargets.map((target) => target.hostId)
        })
      }
    }
  }

  const firstOutcomesRef = useRef(firstOutcomes)
  const activeOutcomeKeysRef = useRef(activeOutcomeKeys)
  useEffect(() => {
    firstOutcomesRef.current = firstOutcomes
    activeOutcomeKeysRef.current = activeOutcomeKeys
  })

  // New targets start their own reads; a late answer from the old ones is dropped.
  useEffect(() => {
    setGroupsUnread(false)
    if (!pairedHostId || allTargets.length === 0) {
      return
    }
    const started = startBotListingReads({
      pairedHostId,
      hosts: allTargets,
      isAnswered: (key) => firstOutcomesRef.current.get(key) === 'answered',
      setListings,
      setGroupsUnread,
      onOutcome: (key, outcome) => {
        if (!activeOutcomeKeysRef.current.has(key)) {
          return
        }
        setFirstOutcomes((previous) => withFirstReadOutcome(previous, key, outcome))
      }
    })
    reads.current = started
    return () => {
      started.stop()
      reads.current = null
    }
  }, [pairedHostId, allTargets])

  useEffect(() => {
    reads.current?.read()
  }, [allTargets, rowsKey, changeKey])

  useEffect(() => {
    if (retryRequest) {
      reads.current?.read(retryRequest.hostIds)
    }
  }, [retryRequest])

  const readPairedChange = useRef({
    change: pairedChangeKey,
    threads: pairedThreadsKey,
    ownWork: pairedOwnWorkKey
  })
  useEffect(() => {
    const last = readPairedChange.current
    if (last.change === pairedChangeKey) {
      return
    }
    readPairedChange.current = {
      change: pairedChangeKey,
      threads: pairedThreadsKey,
      ownWork: pairedOwnWorkKey
    }
    reads.current?.read([LOCAL_EXECUTION_HOST_ID], {
      threads: last.threads !== pairedThreadsKey,
      ownWork: last.ownWork !== pairedOwnWorkKey
    })
  }, [pairedChangeKey, pairedThreadsKey, pairedOwnWorkKey])

  // A failed groups read is read again on its own, with no change to wait for.
  useEffect(() => {
    if (!groupsUnread) {
      return
    }
    const retry = setTimeout(() => {
      setGroupsRetry((count) => count + 1)
      reads.current?.readUnreadGroups()
    }, HOST_REFRESH_FALLBACK_MS)
    return () => clearTimeout(retry)
  }, [groupsUnread, groupsRetry])

  const hydratedServerIds = useKeptServerBotListings({
    pairedHostId,
    serverHosts: effectiveServerHosts,
    listings,
    setListings
  })

  const { failedHostIds, pending } = useMemo(
    () =>
      summarizeFirstReadProgress({
        pairedHostId,
        connected,
        paused,
        targets: allTargets,
        outcomes: firstOutcomes,
        confirmedServerHosts,
        hydratedServerIds,
        listings
      }),
    [
      pairedHostId,
      connected,
      paused,
      allTargets,
      firstOutcomes,
      confirmedServerHosts,
      hydratedServerIds,
      listings
    ]
  )

  const shownListings = useMemo(
    () =>
      shownHostBotListings(listings, serverHosts, t, {
        confirmedServerHosts,
        hydratedServerIds,
        failedHostIds,
        localHostLabel: hostLabel
      }),
    [listings, serverHosts, t, confirmedServerHosts, hydratedServerIds, failedHostIds, hostLabel]
  )

  const localListing = listings.find((listing) => listing.hostId === LOCAL_EXECUTION_HOST_ID)
  const botsOff = localListing?.kind === 'listed' && localListing.createRefusal === 'bots-off'
  const localConfirmedEmpty =
    localListing?.kind === 'listed' &&
    localListing.bots.length === 0 &&
    (localListing.groups?.length ?? 0) === 0

  return useMemo(
    () => ({
      listings: shownListings,
      pending,
      localConfirmedEmpty,
      botsOff
    }),
    [shownListings, pending, localConfirmedEmpty, botsOff]
  )
}
