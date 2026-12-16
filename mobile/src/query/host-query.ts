import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  hashKey,
  notifyManager,
  queryOptions,
  skipToken,
  useQueries,
  useQuery,
  type QueryClient,
  type QueryKey,
  type StaleTimeFunction,
  type UseQueryOptions,
  type UseQueryResult
} from '@tanstack/react-query'
import type { RuntimeClientEventStreamMessage } from '../../../src/shared/remote-runtime/session-graph/runtime-client-events'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostConnectionInvalidation } from './host-connection-invalidation'
import { useHostEventRouter } from './host-event-router'
import {
  hostQueryKey,
  type HostQueryKey,
  type HostQueryParams,
  type HostQueryTarget
} from './host-query-key'
import { holdsRestoredHostQueryData, type HostQueryPersist } from './host-query-persistence'
import { hostReadClient } from './host-read-client'
import { useKeptByKey } from '../hooks/use-kept-by-key'

export type HostQuery<TInput extends HostQueryParams, TData> = {
  family: string
  // Calls the domain's loader. `previous` is the cached data a revalidation may build on; live reads pass none.
  // Absent for a family only its screen can read (its inputs live in the screen); that screen passes `read`.
  fetch?: HostQueryFetch<TInput, TData>
  staleTime?: StaleTimeFunction<TData, Error, TData, HostQueryKey>
  gcTime?: number
  // Reads a stale answer on foreground: one with no change signal, or one an event marked while hidden.
  refetchOnWindowFocus?: boolean
  // For a screen that offers its own Retry, so a lost read is reported instead of sent again.
  retry?: false
  // Kept fresh by a subscription, so the connected edge leaves it alone.
  streamBacked?: boolean
  // Desktop change events that make this family stale (host-event-router), and the least time between reads they cause.
  signal?: HostQuerySignal
  // Kept on the phone between launches (host-query-persistence); absent means memory only.
  persist?: HostQueryPersist<TData>
}

export type HostSignalEvent = Exclude<RuntimeClientEventStreamMessage, { type: 'ready' | 'end' }>

export type HostQuerySignal = {
  events: readonly HostSignalEvent['type'][]
  floorMs?: number
  // Narrows a listed event to the queries it names; without it every query in the family is stale.
  matches?: (event: HostSignalEvent, target: HostQueryTarget, key?: QueryKey) => boolean
}

type HostQueryFetch<TInput extends HostQueryParams, TData> = (
  client: RpcClient,
  target: HostQueryTarget,
  input: TInput,
  previous: TData | undefined,
  read: HostQueryRead
) => Promise<TData>

// `live` marks an action's read (readHostQueryLive), which must not be served from a host-side cache.
// `previousFromStore` says `previous` is an earlier launch's copy that no read in this document confirmed.
// `hostId` names the paired host, for a fetch that shares another family's per-host single-flight.
export type HostQueryRead = {
  live: boolean
  previousFromStore: boolean
  hostId: string
  queryKey?: QueryKey
}

export function defineHostQuery<TInput extends HostQueryParams, TData>(
  query: HostQuery<TInput, TData> & { fetch: HostQueryFetch<TInput, TData> }
): HostQuery<TInput, TData> & { fetch: HostQueryFetch<TInput, TData> }
export function defineHostQuery<TInput extends HostQueryParams, TData>(
  query: HostQuery<TInput, TData>
): HostQuery<TInput, TData>
export function defineHostQuery<TInput extends HostQueryParams, TData>(
  query: HostQuery<TInput, TData>
): HostQuery<TInput, TData> {
  return query
}

function buildHostQueryOptions<TInput extends HostQueryParams, TData, TSelected = TData>(
  query: HostQuery<TInput, TData>,
  client: RpcClient,
  hostId: string,
  target: HostQueryTarget,
  input: TInput
): UseQueryOptions<TData, Error, TSelected, HostQueryKey> & {
  queryKey: HostQueryKey
  initialData?: undefined
} {
  const { family, fetch, streamBacked, signal, persist, ...freshness } = query
  const queryKey = hostQueryKey(hostId, family, target, input)
  return {
    ...freshness,
    queryKey,
    // No abort signal: the host has no cancel, and a screen that unmounts still wants the answer cached.
    queryFn: fetch
      ? ({ client: queryClient, queryKey: activeKey }) =>
          fetch(hostReadClient(client), target, input, queryClient.getQueryData<TData>(queryKey), {
            live: false,
            queryKey: activeKey,
            previousFromStore: holdsRestoredHostQueryData(queryClient, hashKey(queryKey)),
            hostId
          })
      : skipToken,
    meta: { streamBacked, signal, persist }
  }
}

export function hostQueryOptions<TInput extends HostQueryParams, TData>(
  query: HostQuery<TInput, TData>,
  client: RpcClient,
  hostId: string,
  target: HostQueryTarget,
  input: TInput
) {
  return queryOptions(buildHostQueryOptions(query, client, hostId, target, input))
}

// An action's read: no stale copy and nothing built on the cached data; resolves once observers hold the answer.
// `replace` cancels a read already out (its caller rejects rather than resolving with old data) instead of joining it.
// `read` stands in for the family's fetch when the screen holds the inputs; it may stop early once `signal` aborts.
export async function readHostQueryLive<TInput extends HostQueryParams, TData>(
  queryClient: QueryClient,
  query: HostQuery<TInput, TData>,
  host: { hostId: string; client: RpcClient },
  target: HostQueryTarget,
  input: TInput,
  options: { replace: boolean; read?: (signal: AbortSignal) => Promise<TData> }
): Promise<TData> {
  const { hostId, client } = host
  if (options.replace) {
    const queryKey = hostQueryKey(hostId, query.family, target, input)
    await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
  }
  const { fetch } = query
  const { read } = options
  const live =
    fetch &&
    (() =>
      fetch(hostReadClient(client), target, input, undefined, {
        live: true,
        previousFromStore: false,
        hostId
      }))
  if (!read && !live) {
    throw new Error(`${query.family} is read by its screen`)
  }
  const data = await queryClient.query({
    ...hostQueryOptions(query, client, hostId, target, input),
    // Only a call-site reader takes the signal: taking it lets TanStack cancel the read once no screen observes it.
    queryFn: read ? ({ signal }) => read(signal) : live,
    staleTime: 0
  })
  await new Promise<void>((resolve) => notifyManager.schedule(resolve))
  return data
}

// A cached read through the screen's `read`: reuses a fresh answer and joins a read already out. An answer
// an event marked stale as it landed predates that change, so it goes to `onStale` (still the newest one) and is
// read again while `isCurrent` holds: at once after a quiet spell (a write's own event lands mid-read), else
// `floorMs` after it landed.
export async function fetchHostQuery<TInput extends HostQueryParams, TData>(
  queryClient: QueryClient,
  query: HostQuery<TInput, TData>,
  host: { hostId: string; client: RpcClient },
  target: HostQueryTarget,
  input: TInput,
  reader: { read: () => Promise<TData>; isCurrent: () => boolean; onStale: (data: TData) => void }
): Promise<TData> {
  const { isCurrent } = reader
  const options = {
    ...hostQueryOptions(query, host.client, host.hostId, target, input),
    queryFn: reader.read
  }
  const floorMs = query.signal?.floorMs ?? 0
  const before = queryClient.getQueryState(options.queryKey)
  let quiet =
    before?.fetchStatus !== 'fetching' && (before?.dataUpdatedAt ?? 0) + floorMs <= Date.now()
  let data = await queryClient.fetchQuery(options)
  for (;;) {
    const state = queryClient.getQueryState(options.queryKey)
    // A caller that moved on never shows this answer, so it is not read again.
    if (!state?.isInvalidated || !isCurrent()) {
      return data
    }
    reader.onStale(data)
    if (state.fetchStatus === 'idle') {
      const wait = quiet ? 0 : state.dataUpdatedAt + floorMs - Date.now()
      quiet = false
      if (wait > 0) {
        await new Promise((resolve) => setTimeout(resolve, wait))
        if (!isCurrent()) {
          return data
        }
      }
    }
    data = await queryClient.fetchQuery(options)
  }
}

// A read ahead of the user: skipped while the key holds current data, joins a read already out.
export function prefetchHostQuery<TInput extends HostQueryParams, TData>(
  queryClient: QueryClient,
  query: HostQuery<TInput, TData>,
  host: { hostId: string; client: RpcClient },
  target: HostQueryTarget,
  input: TInput
): Promise<void> {
  return queryClient.prefetchQuery({
    ...hostQueryOptions(query, host.client, host.hostId, target, input),
    staleTime: Infinity
  })
}

// Without a client the observer still reads the cached entry, but never fetches.
// Exported for a screen that reads one query per host through useQueries (native Home); it holds each host's router itself.
export function hostObserverOptions<TInput extends HostQueryParams, TData, TSelected = TData>(
  query: HostQuery<TInput, TData>,
  client: RpcClient | null,
  hostId: string,
  target: HostQueryTarget,
  input: TInput
): UseQueryOptions<TData, Error, TSelected, HostQueryKey> {
  if (!client) {
    return {
      queryKey: hostQueryKey(hostId, query.family, target, input),
      queryFn: skipToken,
      // A family that keeps its answer longer keeps it while no client reads it, too.
      ...(query.gcTime === undefined ? {} : { gcTime: query.gcTime }),
      meta: { streamBacked: query.streamBacked, signal: query.signal, persist: query.persist }
    }
  }
  return buildHostQueryOptions<TInput, TData, TSelected>(query, client, hostId, target, input)
}

export function useHostQuery<TInput extends HostQueryParams, TData, TSelected = TData>(
  query: HostQuery<TInput, TData>,
  host: { hostId: string; client: RpcClient | null },
  target: HostQueryTarget,
  input: TInput,
  options?: {
    enabled?: boolean
    subscribed?: boolean
    // A function decides from the data each read leaves, so one read's answer can time the next.
    refetchInterval?: number | false | ((data: TData | undefined) => number | false)
    // Replaces the family's own, e.g. once the host is known to signal every change.
    staleTime?: number
    notifyOnChangeProps?: UseQueryOptions<
      TData,
      Error,
      TSelected,
      HostQueryKey
    >['notifyOnChangeProps']
    select?: (data: TData) => TSelected
  }
): UseQueryResult<TSelected> {
  const { hostId, client } = host
  const enabled = client !== null && options?.enabled !== false
  const refetchInterval = options?.refetchInterval
  const staleTime = options?.staleTime
  const subscribed = options?.subscribed
  const notifyOnChangeProps = options?.notifyOnChangeProps
  const select = options?.select
  const isRefetchIntervalFn = typeof refetchInterval === 'function'
  const refetchIntervalFnRef = useRef<((data: TData | undefined) => number | false) | undefined>(
    isRefetchIntervalFn ? refetchInterval : undefined
  )
  useLayoutEffect(() => {
    refetchIntervalFnRef.current = isRefetchIntervalFn ? refetchInterval : undefined
  }, [isRefetchIntervalFn, refetchInterval])
  const stableRefetchInterval = useCallback(
    (q: { state: { data: TData | undefined } }) =>
      refetchIntervalFnRef.current ? refetchIntervalFnRef.current(q.state.data) : false,
    []
  )
  useHostConnectionInvalidation(hostId, enabled ? client : null)
  // A screen alone on its page has no host list to keep the router; its signalled reads hold one.
  useHostEventRouter(hostId, enabled && query.signal ? client : null)
  // Same options object while nothing changed (target and input count by value), so TanStack's per-render setOptions is a no-op.
  const keyed = useKeptByKey(hashKey([target, input]), { target, input })
  const queryOptions = useMemo((): UseQueryOptions<TData, Error, TSelected, HostQueryKey> => {
    const observer = hostObserverOptions<TInput, TData, TSelected>(
      query,
      client,
      hostId,
      keyed.target,
      keyed.input
    )
    // Disable through the observer, not skipToken: observers share the query's options, so a disabled
    // screen's skipToken would leave an enabled one's key with no fetch for invalidation or intervals.
    return {
      ...observer,
      ...(enabled ? {} : { enabled: false }),
      ...(staleTime === undefined ? {} : { staleTime }),
      ...(subscribed === undefined ? {} : { subscribed }),
      ...(notifyOnChangeProps === undefined ? {} : { notifyOnChangeProps }),
      ...(select === undefined ? {} : { select }),
      ...(isRefetchIntervalFn
        ? { refetchInterval: stableRefetchInterval }
        : refetchInterval === undefined
          ? {}
          : { refetchInterval })
    }
  }, [
    query,
    client,
    hostId,
    keyed,
    enabled,
    staleTime,
    subscribed,
    notifyOnChangeProps,
    select,
    isRefetchIntervalFn,
    stableRefetchInterval,
    refetchInterval
  ])
  return useQuery(queryOptions)
}

// One query per input (e.g. one per open folder), combined into one value; keep `combine` stable so the value is memoized.
export function useHostQueries<TInput extends HostQueryParams, TData, TCombined>(
  query: HostQuery<TInput, TData>,
  host: { hostId: string; client: RpcClient | null },
  target: HostQueryTarget,
  inputs: readonly TInput[],
  combine: (results: UseQueryResult<TData>[]) => TCombined
): TCombined {
  const { hostId, client } = host
  useHostConnectionInvalidation(hostId, client)
  useHostEventRouter(hostId, query.signal ? client : null)
  const keyed = useKeptByKey(hashKey([target, inputs]), { target, inputs })
  const queries = useMemo(
    () =>
      keyed.inputs.map((input) => hostObserverOptions(query, client, hostId, keyed.target, input)),
    [query, client, hostId, keyed]
  )
  return useQueries({ queries, combine })
}
