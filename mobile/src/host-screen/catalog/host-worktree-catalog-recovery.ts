import { useCallback, useLayoutEffect, useRef } from 'react'
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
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
    connection: string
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
  const connection = pageConnectionStamp(client)
  const hosted =
    hostWorktreeCatalogQuery === hostedHostWorktreeCatalogQuery && !!client.getShellHostStatus
  const ownsQuery = () =>
    isCurrent() &&
    client.getState() === 'connected' &&
    pageConnectionStamp(client) === connection &&
    query.isActive() &&
    (!hosted || query.meta?.hostClient === client) &&
    queryClient.getQueryCache().find(match) === query

  if (!ownsQuery()) {
    return
  }
  const existing = pending.get(query)
  if (
    existing?.client === client &&
    existing.connection === connection &&
    existing.intent === intent &&
    existing.fresh === fresh &&
    existing.isCurrent()
  ) {
    // A second action joins the read already owned by the first.
    await existing.read
    return
  }

  const token = Symbol()
  const ownsAttempt = () => pending.get(query)?.token === token && ownsQuery()
  const read = (async () => {
    await queryClient.cancelQueries(match)
    if (!ownsAttempt() || query.state.fetchStatus !== 'idle') {
      return
    }
    const before = query.state
    const recovery = hosted
      ? armHostCatalogRecovery(client, hostId, connection, intent, fresh, ownsAttempt)
      : undefined
    try {
      await query.fetch(undefined, { meta: recovery?.meta })
    } catch {
      // The shared observer surfaces a failed read.
    } finally {
      recovery?.clear()
    }
    if (
      !ownsAttempt() ||
      (recovery && (!recovery.started() || query.state.fetchMeta !== recovery.meta))
    ) {
      return
    }
    const { dataUpdateCount, errorUpdateCount } = query.state
    if (dataUpdateCount > before.dataUpdateCount || errorUpdateCount > before.errorUpdateCount) {
      return { hostId, connection, dataUpdateCount, errorUpdateCount }
    }
  })()
  const owner = { client, connection, read, intent, fresh, token, isCurrent }
  pending.set(query, owner)
  try {
    return await read
  } finally {
    if (pending.get(query) === owner) {
      pending.delete(query)
    }
  }
}

export function useHostCatalogRecovery(hostId: string | undefined, client: RpcClient | null) {
  const queryClient = useQueryClient()
  const current = useRef<{ hostId: string | undefined; client: RpcClient | null } | null>(null)
  useLayoutEffect(() => {
    current.current = { hostId, client }
    return () => {
      current.current = null
    }
  }, [hostId, client])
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
