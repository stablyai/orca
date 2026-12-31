import * as Query from '@tanstack/react-query'
import * as Host from '#shared/execution-host/execution-host'
import { refetchHostQueryAfterInFlight } from '../query/host-event-router'
import { defineHostQuery, hostObserverOptions } from '../query/host-query'
import type { HostQueryKey, HostQueryParams } from '../query/host-query-key'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import * as refresh from '../worktree/execution-hosts/host-worktree-refresh'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { botRelayFeeds, relayInstall } from './core/host-bots-read'
import { mergeHostBotListing, type HostBotListing } from './host-bot-listing'
import * as reads from './host-bot-listing-read'

type Answer = { listing: HostBotListing; groupMisses: number; errors: number }
const pending = new WeakMap<Query.QueryKey, reads.ListingFacts>()
const clients = new WeakMap<RpcClient, number>()
let nextClient = 0
export const MAX_RETRIES = 5

const listingQuery = defineHostQuery<HostQueryParams, Answer>({
  family: 'bots.listing',
  staleTime: Infinity,
  retry: false,
  // The connection epoch starts a new query. Never refetch the outgoing key on connect.
  streamBacked: true,
  signal: {
    events: ['botsChanged'],
    matches(event, target, key) {
      if (!key || target.exec !== Host.LOCAL_EXECUTION_HOST_ID) {
        return false
      }
      // A handoff card update alone leaves the listing unchanged.
      if (
        event.type === 'botsChanged' &&
        event.kinds?.length === 1 &&
        event.kinds[0] === 'requests'
      ) {
        return false
      }
      const scope = refresh.botsChangeScopeOf(event)
      const owed = pending.get(key) ?? reads.NO_FACTS
      pending.set(key, {
        threads: owed.threads || scope === 'host-threads',
        ownWork: owed.ownWork || scope !== 'host'
      })
      return true
    },
    catchUp(key, duplicate) {
      if (!duplicate) {
        pending.set(key, reads.ALL_FACTS)
      }
      return !duplicate
    }
  }
})

export function refreshBotListing(qc: Query.QueryClient, id: string, exec: Host.ExecutionHostId) {
  const queryKey = ['orca', id, listingQuery.family, { exec }]
  for (const query of qc.getQueryCache().findAll({ queryKey })) {
    readAgain(qc, query)
  }
}

function readAgain(cache: Query.QueryClient, query: Query.Query) {
  pending.set(query.queryKey, reads.ALL_FACTS)
  query.invalidate()
  refetchHostQueryAfterInFlight(cache, query)
}

/** Pull to refresh: relayed servers announce no bot changes, so an answered listing is read again too. */
export function rereadListings(cache: Query.QueryClient, paired: string) {
  const queryKey = ['orca', paired, listingQuery.family]
  for (const query of cache.getQueryCache().findAll({ queryKey, type: 'active' })) {
    const { status, fetchStatus, data } = query.state
    if (data) {
      readAgain(cache, query)
    } else if (status === 'error' && fetchStatus === 'idle') {
      query.reset()
      void query.fetch().catch(() => {})
    }
  }
}

export function listingOptions(
  client: RpcClient,
  paired: string,
  target: reads.ListingTarget,
  enabled: boolean
): Query.UseQueryOptions<Answer, Error, Answer, HostQueryKey> {
  const exec = target.hostId
  const token = clients.get(client) ?? ++nextClient
  clients.set(client, token)
  const feed = relayHostsFeed(client)
  if (target.client !== client) {
    botRelayFeeds.set(target.client, feed)
  }
  const params = {
    token,
    epoch: hostConnectionEpoch(client),
    install: target.installationId ?? '',
    returns: feed.getServerReturns(exec)?.count ?? 0
  }
  return {
    ...hostObserverOptions(listingQuery, client, paired, { exec }, params),
    enabled,
    retryOnMount: false,
    refetchOnWindowFocus(query) {
      pending.set(query.queryKey, reads.ALL_FACTS)
      return 'always'
    },
    async queryFn({ client: cache, queryKey }) {
      const state = cache.getQueryState<Answer>(queryKey)
      const previous = state?.data
      const requested = pending.get(queryKey)
      const facts = (previous && requested) ?? reads.ALL_FACTS
      const misses = requested && requested !== reads.NO_FACTS ? 0 : (previous?.groupMisses ?? 0)
      pending.delete(queryKey)
      const assertCurrent = () => {
        const install = relayInstall(feed, exec)
        if (
          hostConnectionEpoch(client) !== params.epoch ||
          (feed.getServerReturns(exec)?.count ?? 0) !== params.returns ||
          (install !== undefined && (install ?? '') !== params.install)
        ) {
          throw new ReadCrossedReconnectError()
        }
      }
      const server = exec !== Host.LOCAL_EXECUTION_HOST_ID
      const reply = await reads.readHostBotListing(target, server, facts, assertCurrent)
      assertCurrent()
      if (!reply || reply.kind === 'read-failed') {
        throw new Error('bot_listing_unavailable')
      }
      return {
        listing: mergeHostBotListing(previous?.listing, reply, facts.threads),
        errors: state?.errorUpdateCount ?? 0,
        groupMisses: reply.kind === 'listed' && !reply.groups ? misses + 1 : 0
      }
    }
  }
}

export function deadlineFor(key: Query.QueryKey, result: Query.UseQueryResult<Answer>) {
  const { data, error, dataUpdatedAt, errorUpdatedAt, fetchStatus } = result
  const count = data?.listing.kind === 'listed' ? data.listing.needsYouChangeInMs : undefined
  const countsAt = count === undefined ? Infinity : Math.max(count, 0) + 1000
  const retryGroups = data?.groupMisses && data.groupMisses <= MAX_RETRIES
  const groupsAt = retryGroups ? refresh.HOST_REFRESH_FALLBACK_MS : Infinity
  const failures = result.errorUpdateCount - (data?.errors ?? 0)
  const scheduled = Math.min(countsAt, groupsAt)
  const noDeadline = !error && (!data || scheduled === Infinity)
  if (fetchStatus !== 'idle' || noDeadline || failures > MAX_RETRIES) {
    return null
  }
  const delay = error ? refresh.HOST_REFRESH_FALLBACK_MS * 2 ** (failures - 1) : scheduled
  const stamp = error ? errorUpdatedAt : dataUpdatedAt
  const due = stamp + Math.min(delay, 2 ** 31 - 1)
  return { hash: Query.hashKey(key), due, stamp, countsOnly: !error && countsAt < groupsAt }
}

type Timer = NonNullable<ReturnType<typeof deadlineFor>> & { id: ReturnType<typeof setTimeout> }
export function botTimers(cache: Query.QueryClient) {
  const timers = new Map<string, Timer>()
  return (deadlines: ReturnType<typeof deadlineFor>[]) => {
    const keep = new Set<string>()
    for (const entry of deadlines) {
      if (!entry) {
        continue
      }
      const { hash, due, countsOnly } = entry
      keep.add(hash)
      const old = timers.get(hash)
      if (old?.due === due && old.stamp === entry.stamp && old.countsOnly === countsOnly) {
        continue
      }
      clearTimeout(old?.id)
      const fire = () => {
        timers.delete(hash)
        const query = cache.getQueryCache().get(hash)
        if (
          query?.isActive() &&
          query.state.fetchStatus === 'idle' &&
          Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt) === entry.stamp
        ) {
          if (countsOnly && !pending.has(query.queryKey)) {
            pending.set(query.queryKey, reads.NO_FACTS)
          }
          void query.fetch().catch(() => {})
        }
      }
      timers.set(hash, { ...entry, id: setTimeout(fire, Math.max(0, due - Date.now())) })
    }
    for (const [hash, timer] of timers) {
      if (!keep.has(hash)) {
        clearTimeout(timer.id)
        timers.delete(hash)
      }
    }
  }
}
