import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { closedThreadRow } from './closed-thread-entries'
import { closedThreadsQuery, type ClosedThreads } from './closed-threads-query'
import type { ClosedThreadRow } from './row-thread'
import { NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'

/** Each computer's threads whose tab is gone, with those of the hosts it relays. */
export function useClosedThreads(
  hosts: readonly { hostId: string; client: RpcClient | null }[],
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  subscribed: boolean
): Readonly<Record<string, readonly ClosedThreadRow[]>> {
  // A string, so the reads keep their identity while the agents of those hosts change.
  const relayedKey = JSON.stringify(
    hosts.map(({ hostId }) => worktreeInfo[hostId]?.threadHosts ?? [])
  )
  const places = useMemo(() => {
    const relayed: NonNullable<HostWorktreeInfo['threadHosts']>[] = JSON.parse(relayedKey)
    return hosts.flatMap(({ hostId, client }, at) => [
      { hostId, client, executionHost: undefined },
      ...(relayed[at] ?? []).map((executionHost) => ({ hostId, client, executionHost }))
    ])
  }, [hosts, relayedKey])
  const queries = useMemo(
    () =>
      places.map(({ hostId, client, executionHost }) =>
        hostObserverOptions(
          closedThreadsQuery,
          client,
          hostId,
          { exec: executionHost?.id ?? LOCAL_EXECUTION_HOST_ID },
          NO_HOST_LIST_INPUT
        )
      ),
    [places]
  )
  const combine = useCallback(
    (results: QueryObserverResult<ClosedThreads>[]) => {
      const byHost: Record<string, ClosedThreadRow[]> = {}
      places.forEach(({ hostId, executionHost }, at) => {
        const rows = (byHost[hostId] ??= [])
        for (const thread of results[at]?.data?.threads ?? []) {
          rows.push(closedThreadRow(thread, executionHost))
        }
      })
      return byHost
    },
    [places]
  )
  return useQueries({ queries, combine, subscribed })
}
