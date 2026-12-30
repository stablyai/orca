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
import { mergeHostBotListing, shownHostBotListings, type HostBotListing } from './host-bot-listing'
import { hostBotsKey } from './core/host-bots-read'
import type { ListingTarget } from './host-bot-listing-read'
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query'
import * as botQueries from './host-bot-listing-query'
import { keptBotListsFamily, keptBots, useKeepBots } from './hosts/kept-bot-lists'
import { useKeptServerBotListings } from './hosts/use-kept-server-bot-listings'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

const NO_LISTINGS: readonly HostBotListing[] = []

const keptListings = (cache: QueryClient, hostId: string | undefined) =>
  keptBots(cache, keptBotListsFamily, hostId) ?? NO_LISTINGS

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
  /** Incremented by pull-to-refresh, which reads every host's listing again. */
  refreshGeneration?: number
  /** True while a kept-mounted sidebar is hidden: stops timers and reads while preserving listings. */
  paused?: boolean
}) {
  const t = useMobileTranslation()
  const {
    client,
    pairedHostId,
    connState,
    hostCapabilities,
    hostLabel,
    serverHosts,
    confirmedServerHosts: confirmed,
    refreshGeneration = 0,
    paused = false
  } = args
  const cache = useQueryClient()
  const relaysCreate = hostCapabilities.includes(BOTS_CREATE_RUNTIME_CAPABILITY)
  const [listings, setListings] = useState(() => keptListings(cache, pairedHostId))
  const [listedFor, setListedFor] = useState(pairedHostId)
  const retained = useMemo(
    () =>
      new Map(
        (listedFor === pairedHostId ? listings : keptListings(cache, pairedHostId)).map((l) => [
          l.hostId,
          l
        ])
      ),
    [cache, listedFor, pairedHostId, listings]
  )
  const targets: ListingTarget[] = []
  if (client && pairedHostId) {
    const key = hostBotsKey(pairedHostId)
    targets.push({ hostId: LOCAL_EXECUTION_HOST_ID, hostLabel, client, key })
    for (const { hostId, label, relay, installationId } of confirmed ?? []) {
      const scoped =
        relay === 'ready' && rpcClientForExecutionHost(client, hostCapabilities, hostId)
      if (scoped) {
        const key = hostBotsKey(pairedHostId, hostId)
        targets.push({ hostId, hostLabel: label, client: scoped, key, installationId })
      }
    }
  }
  const enabled = connState === 'connected' && !paused
  const queries = targets.map((target) =>
    botQueries.listingOptions(client!, pairedHostId!, target, enabled)
  )
  const { live, failed, waiting, deadlines } = useQueries({
    queries,
    subscribed: !paused,
    combine(results) {
      const live: HostBotListing[] = []
      const failed: ExecutionHostId[] = []
      let waiting = false
      const deadlines = (paused ? [] : results).map((result, index) => {
        if (result.data) {
          live.push(result.data.listing)
        } else if (result.isError && result.errorUpdateCount > botQueries.MAX_RETRIES) {
          failed.push(targets[index]!.hostId)
        } else {
          waiting = true
        }
        return botQueries.deadlineFor(queries[index]!.queryKey, result)
      })
      return { live, failed, waiting, deadlines }
    }
  })
  const [lastLive, setLastLive] = useState<HostBotListing[]>()
  if ((!paused && lastLive !== live) || listedFor !== pairedHostId) {
    setListedFor(pairedHostId)
    setLastLive(live)
    const next = new Map(retained)
    const unchanged = new Set(lastLive)
    for (const entry of live) {
      if (!unchanged.has(entry) || !next.has(entry.hostId)) {
        next.set(entry.hostId, mergeHostBotListing(retained.get(entry.hostId), entry, true))
      }
    }
    setListings([...next.values()])
  }
  const timers = useMemo(() => botQueries.botTimers(cache), [cache])
  useEffect(() => () => timers([]), [timers])
  const lastRefreshGeneration = useRef(refreshGeneration)
  useEffect(() => {
    timers(enabled ? deadlines : [])
    if (enabled && lastRefreshGeneration.current !== refreshGeneration) {
      lastRefreshGeneration.current = refreshGeneration
      if (pairedHostId) {
        botQueries.rereadListings(cache, pairedHostId)
      }
    }
  }, [cache, enabled, deadlines, refreshGeneration, pairedHostId, timers])

  const hydratedServerIds = useKeptServerBotListings({
    pairedHostId,
    confirmed: !paused && confirmed != null,
    serverHosts: paused ? [] : (confirmed ?? serverHosts),
    listings,
    setListings
  })
  const hydrating = confirmed?.some(({ hostId, relay, installationId }) => {
    const last = retained.get(hostId)
    return (
      relay !== 'ready' &&
      relay !== 'update-needed' &&
      !hydratedServerIds.has(hostId) &&
      !(last?.kind === 'listed' && last.installationId === installationId)
    )
  })
  const pending = enabled && (waiting || !!hydrating)
  const shownListings = useMemo(
    () =>
      shownHostBotListings(listings, serverHosts, t, {
        confirmedServerHosts: confirmed,
        hydratedServerIds,
        failedHostIds: new Set(failed),
        relaysCreate,
        localHostLabel: hostLabel
      }),
    [listings, serverHosts, t, confirmed, hydratedServerIds, failed, hostLabel, relaysCreate]
  )

  const answered = !paused && live.length > 0
  const toKeep = useMemo(
    () =>
      answered
        ? shownListings.filter(({ kind }) => kind === 'listed' || kind === 'update-needed')
        : null,
    [answered, shownListings]
  )
  useKeepBots(keptBotListsFamily, pairedHostId, toKeep)
  // The list opened with its Bots section in place, so nothing is left to announce as loading.
  const [openedKept, setOpenedKept] = useState({ pairedHostId, kept: listings.length > 0 })
  if (openedKept.pairedHostId !== pairedHostId) {
    setOpenedKept({ pairedHostId, kept: retained.size > 0 })
  }

  const localListing = live.find((listing) => listing.hostId === LOCAL_EXECUTION_HOST_ID)
  const botsOff = localListing?.kind === 'listed' && localListing.createRefusal === 'bots-off'
  const localConfirmedEmpty =
    localListing?.kind === 'listed' &&
    localListing.bots.length === 0 &&
    Array.isArray(localListing.groups) &&
    localListing.groups.length === 0

  return {
    listings: shownListings,
    pending,
    localConfirmedEmpty,
    botsOff,
    openedKept: openedKept.kept,
    listingsLive: answered
  }
}
