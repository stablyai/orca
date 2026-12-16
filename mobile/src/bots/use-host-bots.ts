import { useEffect, useMemo, useRef, useState } from 'react'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { shownHostBotListings, type HostBotListing } from './host-bot-listing'
import { hostBotsKey } from './host-bots-read'
import type { ListingTarget } from './host-bot-listing-read'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { listingOptions, MAX_RETRIES, scheduleListing } from './host-bot-listing-query'
import { useKeptServerBotListings } from './use-kept-server-bot-listings'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

const NO_LISTINGS: readonly HostBotListing[] = []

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
    refreshGeneration = 0,
    paused = false
  } = args
  const cache = useQueryClient()
  const connected = connState === 'connected'
  const relaysCreate = hostCapabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY)
  const targets: ListingTarget[] = []
  if (client && pairedHostId) {
    targets.push({
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel,
      client,
      key: hostBotsKey(pairedHostId)
    })
    for (const host of confirmedServerHosts ?? []) {
      if (host.relay !== 'ready') {
        continue
      }
      const scoped = rpcClientForExecutionHost(client, hostCapabilities, host.hostId)
      if (scoped) {
        targets.push({
          hostId: host.hostId,
          hostLabel: host.label,
          client: scoped,
          key: hostBotsKey(pairedHostId, host.hostId),
          ...(host.installationId ? { installationId: host.installationId } : {})
        })
      }
    }
  }
  const enabled = connected && !paused
  const queries = targets.map((target) => listingOptions(client!, pairedHostId!, target, enabled))
  const { live, failed, waiting, deadlines } = useQueries({
    queries,
    combine(results) {
      const live: HostBotListing[] = []
      const failed: ListingTarget['hostId'][] = []
      let waiting = false
      const deadlines = results.map((result, index) => {
        if (result.data) {
          live.push(result.data.listing)
        } else if (result.isError && result.errorUpdateCount > MAX_RETRIES) {
          failed.push(targets[index]!.hostId)
        } else {
          waiting = true
        }
        return {
          key: queries[index]!.queryKey,
          dataAt: result.dataUpdatedAt,
          errorAt: result.errorUpdatedAt,
          fetch: result.fetchStatus
        }
      })
      return { live, failed, waiting, deadlines }
    }
  })
  // A warm mount paints the current answers immediately. Keep them for disconnected hosts.
  const [listings, setListings] = useState<readonly HostBotListing[]>(live)
  const [listedFor, setListedFor] = useState(pairedHostId)
  const [lastLive, setLastLive] = useState(live)
  if (lastLive !== live || listedFor !== pairedHostId) {
    setListedFor(pairedHostId)
    setLastLive(live)
    const prior = listedFor === pairedHostId ? listings : NO_LISTINGS
    setListings([
      ...live,
      ...prior.filter((entry) => !live.some((answer) => answer.hostId === entry.hostId))
    ])
  }
  const lastRefreshGeneration = useRef(refreshGeneration)
  useEffect(() => {
    if (!enabled) {
      return
    }
    if (lastRefreshGeneration.current !== refreshGeneration) {
      lastRefreshGeneration.current = refreshGeneration
      void cache.resetQueries({
        queryKey: ['orca', pairedHostId, 'bots.listing'],
        type: 'active',
        predicate: ({ state }) =>
          !state.data && state.status === 'error' && state.fetchStatus === 'idle'
      })
    }
    const timers = deadlines.map(({ key }) => scheduleListing(cache, key))
    return () => timers.forEach((timer) => clearTimeout(timer))
  }, [cache, enabled, deadlines, refreshGeneration, pairedHostId])

  const hydratedServerIds = useKeptServerBotListings({
    pairedHostId,
    serverHosts: confirmedServerHosts ?? serverHosts,
    listings,
    setListings
  })
  const failedHostIds = useMemo(() => new Set(failed), [failed])
  const pending =
    enabled &&
    (waiting ||
      !!confirmedServerHosts?.some(
        (host) =>
          host.relay !== 'ready' &&
          host.relay !== 'update-needed' &&
          !hydratedServerIds.has(host.hostId) &&
          !listings.some(
            (l) =>
              l.hostId === host.hostId &&
              l.kind === 'listed' &&
              l.installationId === host.installationId
          )
      ))
  const shownListings = useMemo(
    () =>
      shownHostBotListings(listings, serverHosts, t, {
        confirmedServerHosts,
        hydratedServerIds,
        failedHostIds,
        relaysCreate,
        localHostLabel: hostLabel
      }),
    [
      listings,
      serverHosts,
      t,
      confirmedServerHosts,
      hydratedServerIds,
      failedHostIds,
      hostLabel,
      relaysCreate
    ]
  )

  const localListing = live.find((listing) => listing.hostId === LOCAL_EXECUTION_HOST_ID)
  const botsOff = localListing?.kind === 'listed' && localListing.createRefusal === 'bots-off'
  const localConfirmedEmpty =
    localListing?.kind === 'listed' &&
    localListing.bots.length === 0 &&
    Array.isArray(localListing.groups) &&
    localListing.groups.length === 0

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
