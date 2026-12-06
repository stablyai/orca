import { useEffect, useState } from 'react'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { hostReadClient } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { readWorktreeFirstPage } from '../../worktree/catalog/worktree-catalog-first-page'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { hostWorktreeCatalogKey } from './host-worktree-catalog-query'
import type { HostWorktreeDisplay } from './host-worktree-display'

// Keep the attempt identity without retaining its resolved full catalog in view state.
const prefixOwners = new WeakMap<Promise<unknown>, symbol>()

export function useNonHostedWorktreePrefix(args: {
  client: RpcClient | null
  hostId: string | undefined
  catalog: UseQueryResult<WorktreeCatalogSnapshot>
  display: HostWorktreeDisplay
}) {
  const { client, hostId, catalog, display } = args
  const queryClient = useQueryClient()
  const connection = client && pageConnectionStamp(client)
  const query =
    client && hostId
      ? queryClient.getQueryCache().find({ queryKey: hostWorktreeCatalogKey(hostId), exact: true })
      : undefined
  const cold =
    catalog.data === undefined &&
    !display.failure &&
    (display.source === 'transient' || (display.source === 'restored' && display.rows.length === 0))
  const [prefix, setPrefix] = useState<{
    owner: symbol
    connection: string
    rows: Worktree[]
  }>()
  useEffect(() => {
    if (!client || !connection || !query || !cold) {
      return
    }
    let disposed = false
    let active: { attempt: Promise<unknown>; abort: AbortController } | undefined
    const sync = () => {
      if (disposed) {
        return
      }
      const attempt =
        query.state.fetchStatus === 'fetching' && query.state.status === 'pending'
          ? query.promise
          : undefined
      if (active?.attempt === attempt) {
        return
      }
      active?.abort.abort()
      active = undefined
      if (!attempt || pageConnectionStamp(client) !== connection) {
        return
      }
      const owner = prefixOwners.get(attempt) ?? Symbol()
      prefixOwners.set(attempt, owner)
      const abort = new AbortController()
      active = { attempt, abort }
      void readWorktreeFirstPage(hostReadClient(client), { signal: abort.signal })
        .then((rows) => {
          if (
            rows?.length &&
            !abort.signal.aborted &&
            pageConnectionStamp(client) === connection &&
            query.promise === attempt &&
            query.state.fetchStatus === 'fetching' &&
            query.state.status === 'pending'
          ) {
            setPrefix({ owner, connection, rows })
          }
        })
        .catch(() => {})
    }
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.query === query) {
        queueMicrotask(sync)
      }
    })
    queueMicrotask(sync)
    return () => {
      disposed = true
      stop()
      active?.abort.abort()
    }
  }, [client, connection, query, queryClient, cold])

  const attempt = query?.promise
  return catalog.isFetching &&
    cold &&
    attempt &&
    prefix &&
    prefix.owner === prefixOwners.get(attempt) &&
    prefix.connection === connection
    ? prefix.rows
    : undefined
}
