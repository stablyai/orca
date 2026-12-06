import { useCallback, useLayoutEffect, useRef } from 'react'
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import { hostObserverOwnsClient } from '../../query/host-query'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import { armHostCatalogRecovery, type CatalogRecoveryIntent } from './host-worktree-catalog-load'
import {
  hostedHostWorktreeCatalogQuery,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery
} from './host-worktree-catalog-query'
import type { WorktreeCatalogModalAnswer } from './host-worktree-display'

type RecoveryOptions = {
  intent: CatalogRecoveryIntent
  fresh: boolean
}

const pending = new WeakMap<
  Query,
  RecoveryOptions & {
    client: RpcClient
    token: symbol
    isCurrent: () => boolean
    read: Promise<unknown>
  }
>()

export async function recoverHostWorktreeCatalog(
  queryClient: QueryClient,
  hostId: string,
  client: RpcClient,
  { intent, fresh }: RecoveryOptions,
  isCurrent: () => boolean
): Promise<WorktreeCatalogModalAnswer | undefined> {
  const match = { queryKey: hostWorktreeCatalogKey(hostId), exact: true } as const
  const query = queryClient.getQueryCache().find(match)
  if (!query) {
    return
  }
  let connection = pageConnectionStamp(client)
  const hosted =
    hostWorktreeCatalogQuery === hostedHostWorktreeCatalogQuery && !!client.getShellHostStatus
  const caller = query.observers.find((observer) => hostObserverOwnsClient(observer, client))
  const reader = caller?.options
  const queryFn = reader?.queryFn
  if (!caller || !reader || typeof queryFn !== 'function') {
    return
  }
  const ownsQuery = () =>
    isCurrent() &&
    client.getState() === 'connected' &&
    query.observers.includes(caller) &&
    hostObserverOwnsClient(caller, client) &&
    queryClient.getQueryCache().find(match) === query

  if (!ownsQuery()) {
    return
  }
  if (
    !hosted &&
    intent === 'pull' &&
    query.state.data === undefined &&
    query.state.fetchStatus !== 'idle'
  ) {
    await query.promise?.catch(() => {})
    return
  }
  const existing = pending.get(query)
  if (
    existing?.client === client &&
    existing.intent === intent &&
    existing.fresh === fresh &&
    existing.isCurrent()
  ) {
    // A second action joins the read already owned by the first.
    await existing.read
    return
  }

  const token = Symbol()
  let retryAfterCutover = false
  const ownsConnection = () => pageConnectionStamp(client) === connection
  const ownsAttempt = () => pending.get(query)?.token === token && ownsQuery()
  const read = (async () => {
    await queryClient.cancelQueries(match)
    if (!ownsAttempt() || !ownsConnection() || query.state.fetchStatus !== 'idle') {
      return
    }
    const before = query.state
    const recovery = hosted
      ? armHostCatalogRecovery(
          client,
          hostId,
          connection,
          intent,
          fresh,
          () => ownsAttempt() && ownsConnection()
        )
      : undefined
    const meta = recovery?.meta ?? {}
    try {
      await query.fetch(
        {
          ...reader,
          behavior: {
            onFetch(context) {
              if (context.fetchOptions?.meta !== meta) {
                return
              }
              // Another observer can set shared options while this fetch is starting.
              context.fetchFn = () => {
                const currentConnection = pageConnectionStamp(client)
                if (
                  !ownsAttempt() ||
                  query.state.fetchMeta !== meta ||
                  (currentConnection !== connection && !retryAfterCutover)
                ) {
                  throw new WorktreeCatalogReadError('not_connected')
                }
                connection = currentConnection
                retryAfterCutover = false
                const result = queryFn({
                  client: context.client,
                  queryKey: context.queryKey,
                  meta: reader.meta,
                  get signal() {
                    return context.signal
                  }
                })
                if (hosted) {
                  return result
                }
                return Promise.resolve(result).catch((error: unknown) => {
                  // The app retryer can follow a cutover of the same logical client.
                  retryAfterCutover = isLogicalClientCutoverError(error)
                  throw error
                })
              }
            }
          }
        },
        { meta }
      )
    } catch {
      // The shared observer surfaces a failed read.
    } finally {
      recovery?.clear()
    }
    if (
      !ownsAttempt() ||
      !ownsConnection() ||
      query.state.fetchMeta !== meta ||
      (recovery && !recovery.started())
    ) {
      return
    }
    const { dataUpdateCount, errorUpdateCount } = query.state
    if (dataUpdateCount > before.dataUpdateCount || errorUpdateCount > before.errorUpdateCount) {
      return { hostId, connection, dataUpdateCount, errorUpdateCount }
    }
  })()
  const owner = {
    client,
    read,
    intent,
    fresh,
    token,
    isCurrent: () => ownsQuery() && (ownsConnection() || retryAfterCutover)
  }
  pending.set(query, owner)
  try {
    return await read
  } finally {
    if (pending.get(query) === owner) {
      pending.delete(query)
    }
  }
}

export function useHostCatalogRecovery(
  hostId: string | undefined,
  client: RpcClient | null,
  subscribed: boolean
) {
  const queryClient = useQueryClient()
  const current = useRef<{ hostId: string | undefined; client: RpcClient | null } | null>(null)
  useLayoutEffect(() => {
    current.current = subscribed ? { hostId, client } : null
    return () => {
      current.current = null
    }
  }, [hostId, client, subscribed])
  return useCallback(
    (options: RecoveryOptions) => {
      if (hostId && client) {
        return recoverHostWorktreeCatalog(
          queryClient,
          hostId,
          client,
          options,
          () => current.current?.hostId === hostId && current.current.client === client
        )
      }
    },
    [queryClient, hostId, client]
  )
}
