import {
  hashKey,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult
} from '@tanstack/react-query'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { refetchHostQueryAfterInFlight } from '../query/host-event-router'
import { defineHostQuery, hostObserverOptions } from '../query/host-query'
import type { HostQueryKey, HostQueryParams } from '../query/host-query-key'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  botsChangeScopeOf,
  HOST_REFRESH_FALLBACK_MS
} from '../worktree/execution-hosts/host-worktree-refresh'
import { relayHostsFeed } from '../worktree/execution-hosts/relay-hosts-feed'
import { botRelayFeeds } from './host-bots-read'
import { mergeHostBotListing, type HostBotListing } from './host-bot-listing'
import {
  ALL_FACTS,
  NO_FACTS,
  readHostBotListing,
  type ListingFacts,
  type ListingTarget
} from './host-bot-listing-read'

type Answer = { listing: HostBotListing; missingGroups: boolean }
const pending = new WeakMap<QueryKey, ListingFacts>()
const clients = new WeakMap<RpcClient, number>()
let nextClient = 0
export const MAX_RETRIES = 5

class ListingFailure extends Error {
  constructor(readonly attempts: number) {
    super('bot_listing_unavailable')
  }
}

const listingQuery = defineHostQuery<HostQueryParams, Answer>({
  family: 'bots.listing',
  staleTime: Infinity,
  retry: false,
  // The connection epoch starts a new query. Never refetch the outgoing key on connect.
  streamBacked: true,
  signal: {
    events: ['botsChanged'],
    matches(event, target, key) {
      if (!key || target.exec !== LOCAL_EXECUTION_HOST_ID) {
        return false
      }
      const scope = botsChangeScopeOf(event)
      const owed = pending.get(key) ?? NO_FACTS
      pending.set(key, {
        threads: owed.threads || scope === 'host-threads',
        ownWork: owed.ownWork || scope !== 'host'
      })
      return true
    },
    catchUp(key, alreadyReady) {
      if (alreadyReady) {
        return false
      }
      pending.set(key, ALL_FACTS)
      return true
    }
  }
})

export function refreshBotListing(cache: QueryClient, hostId: string, exec: ExecutionHostId) {
  for (const query of cache
    .getQueryCache()
    .findAll({ queryKey: ['orca', hostId, listingQuery.family, { exec }] })) {
    pending.set(query.queryKey, ALL_FACTS)
    query.invalidate()
    if (query.isActive() || query.state.fetchStatus === 'fetching') {
      refetchHostQueryAfterInFlight(cache, query)
    }
  }
}

export function retryListings(cache: QueryClient, paired: string) {
  const queryKey = ['orca', paired, listingQuery.family]
  for (const query of cache.getQueryCache().findAll({ queryKey, type: 'active' })) {
    const { status, fetchStatus, data } = query.state
    if (status === 'error' && fetchStatus === 'idle') {
      if (!data) {
        query.reset()
      }
      pending.set(query.queryKey, ALL_FACTS)
      void query.fetch().catch(() => {})
    }
  }
}

export function listingOptions(
  client: RpcClient,
  paired: string,
  target: ListingTarget,
  enabled: boolean,
  retained?: HostBotListing
): UseQueryOptions<Answer, Error, Answer, HostQueryKey> {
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
      pending.set(query.queryKey, ALL_FACTS)
      return 'always'
    },
    async queryFn({ client: cache, queryKey }) {
      const state = cache.getQueryState<Answer>(queryKey)
      const previous = state?.data
      const requested = pending.get(queryKey)
      const facts = previous ? (requested ?? ALL_FACTS) : ALL_FACTS
      pending.delete(queryKey)
      const assertCurrent = () => {
        const host = feed.getSnapshot()?.find((entry) => entry.hostId === exec)
        if (
          hostConnectionEpoch(client) !== params.epoch ||
          (feed.getServerReturns(exec)?.count ?? 0) !== params.returns ||
          (host && (host.installationId ?? '') !== params.install)
        ) {
          throw new ReadCrossedReconnectError()
        }
      }
      const server = exec !== LOCAL_EXECUTION_HOST_ID
      const reply = await readHostBotListing(target, server, facts, assertCurrent)
      assertCurrent()
      if (!reply || reply.kind === 'read-failed') {
        const prior = requested === ALL_FACTS ? null : state?.error
        throw new ListingFailure(prior instanceof ListingFailure ? prior.attempts + 1 : 1)
      }
      const listing = mergeHostBotListing(previous?.listing ?? retained, reply, facts.threads)
      return { listing, missingGroups: reply.kind === 'listed' && !reply.groups }
    }
  }
}

export function deadlineFor(key: QueryKey, result: UseQueryResult<Answer>) {
  const { data, error, dataUpdatedAt, errorUpdatedAt, fetchStatus } = result
  const count = data?.listing.kind === 'listed' ? data.listing.needsYouChangeInMs : undefined
  const countsAt = count === undefined ? Infinity : Math.max(count, 0) + 1000
  const groupsAt = data?.missingGroups ? HOST_REFRESH_FALLBACK_MS : Infinity
  const failures =
    data && error instanceof ListingFailure ? error.attempts : result.errorUpdateCount
  const scheduled = Math.min(countsAt, groupsAt)
  if (
    fetchStatus !== 'idle' ||
    (!error && !data) ||
    (data && scheduled === Infinity) ||
    (error && failures > MAX_RETRIES)
  ) {
    return null
  }
  const delay = error ? HOST_REFRESH_FALLBACK_MS * 2 ** (failures - 1) : scheduled
  const stamp = error ? errorUpdatedAt : dataUpdatedAt
  const due = stamp + Math.min(delay, 2 ** 31 - 1)
  return { hash: hashKey(key), due, stamp, countsOnly: !error && countsAt < groupsAt }
}

type Timer = { due: number; id: ReturnType<typeof setTimeout> }
export function botTimers(cache: QueryClient) {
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
      if (old?.due === due) {
        continue
      }
      clearTimeout(old?.id)
      const id = setTimeout(
        () => {
          timers.delete(hash)
          const query = cache.getQueryCache().get(hash)
          if (
            query?.isActive() &&
            query.state.fetchStatus === 'idle' &&
            Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt) === entry.stamp
          ) {
            if (countsOnly && !pending.has(query.queryKey)) {
              pending.set(query.queryKey, NO_FACTS)
            }
            void query.fetch().catch(() => {})
          }
        },
        Math.max(0, due - Date.now())
      )
      timers.set(hash, { due, id })
    }
    for (const [hash, timer] of timers) {
      if (!keep.has(hash)) {
        clearTimeout(timer.id)
        timers.delete(hash)
      }
    }
  }
}
