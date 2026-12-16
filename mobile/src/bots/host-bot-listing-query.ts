import type { QueryClient, QueryKey, UseQueryOptions } from '@tanstack/react-query'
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
    if (query.isActive()) {
      refetchHostQueryAfterInFlight(cache, query)
    }
  }
}

export function listingOptions(
  client: RpcClient,
  paired: string,
  target: ListingTarget,
  enabled: boolean
): UseQueryOptions<Answer, Error, Answer, HostQueryKey> {
  const exec = target.hostId
  const token = clients.get(client) ?? ++nextClient
  clients.set(client, token)
  const params = {
    token,
    epoch: hostConnectionEpoch(client),
    install: target.installationId ?? '',
    returns: relayHostsFeed(client).getServerReturns(exec)?.count ?? 0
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
      const previous = cache.getQueryData<Answer>(queryKey)
      const facts = previous ? (pending.get(queryKey) ?? ALL_FACTS) : ALL_FACTS
      pending.delete(queryKey)
      const assertCurrent = () => {
        const feed = relayHostsFeed(client)
        const host = feed.getSnapshot()?.find((entry) => entry.hostId === exec)
        if (
          hostConnectionEpoch(client) !== params.epoch ||
          (feed.getServerReturns(exec)?.count ?? 0) !== params.returns ||
          (host && (host.installationId ?? '') !== params.install)
        ) {
          throw new ReadCrossedReconnectError()
        }
      }
      const reply = await readHostBotListing(
        target,
        exec !== LOCAL_EXECUTION_HOST_ID,
        facts,
        assertCurrent
      )
      assertCurrent()
      if (!reply || reply.kind === 'read-failed') {
        throw new Error('bot_listing_unavailable')
      }
      const listing = mergeHostBotListing(
        previous ? [previous.listing] : [],
        exec,
        reply,
        facts.threads
      )[0]!
      return { listing, missingGroups: reply.kind === 'listed' && !reply.groups }
    }
  }
}

export function scheduleListing(cache: QueryClient, key: QueryKey) {
  const query = cache.getQueryCache().find({ queryKey: key, exact: true })
  if (!query || query.state.fetchStatus !== 'idle') {
    return
  }
  const { errorUpdateCount, errorUpdatedAt, dataUpdatedAt } = query.state
  const data = cache.getQueryData<Answer>(key)
  const count = data?.listing.kind === 'listed' ? data.listing.needsYouChangeInMs : undefined
  const countsAt = count === undefined ? Infinity : Math.max(count, 0) + 1000
  const groupsAt = data?.missingGroups ? HOST_REFRESH_FALLBACK_MS : Infinity
  const delay = data
    ? Math.min(countsAt, groupsAt)
    : errorUpdateCount && errorUpdateCount <= MAX_RETRIES
      ? HOST_REFRESH_FALLBACK_MS * 2 ** (errorUpdateCount - 1)
      : Infinity
  if (!Number.isFinite(delay)) {
    return
  }
  const due = Math.max(errorUpdatedAt, dataUpdatedAt) + Math.min(delay, 2 ** 31 - 1)
  return setTimeout(
    () => {
      if (
        !query.isActive() ||
        query.state.fetchStatus !== 'idle' ||
        query.state.dataUpdatedAt !== dataUpdatedAt ||
        query.state.errorUpdateCount !== errorUpdateCount
      ) {
        return
      }
      if (countsAt < groupsAt && !pending.has(query.queryKey)) {
        pending.set(query.queryKey, NO_FACTS)
      }
      refetchHostQueryAfterInFlight(cache, query)
    },
    Math.max(0, due - Date.now())
  )
}
