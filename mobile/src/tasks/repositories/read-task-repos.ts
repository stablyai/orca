import type { QueryClient } from '@tanstack/react-query'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import { hostQueryKey } from '../../query/host-query-key'
import { findFreshHostQuery } from '../../query/host-read-client'
import { newTabRepoListRead } from '../../session/agent-launch/mobile-runtime-repo-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'

/** The computer's projects: as its own page read them within the last minute, unless a `live` read is asked for. */
export async function readTaskRepos(
  queryClient: QueryClient,
  hostId: string,
  client: RpcClient,
  live: boolean
): Promise<RepoSummary[]> {
  const { freshData } = findFreshHostQuery<HostRepoCatalog>(
    queryClient,
    hostQueryKey(hostId, hostRepoCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
  )
  const rows =
    live || !freshData
      ? newTabRepoListRead.interpret(
          await newTabRepoListRead.request(client, { deferInlineIcons: true })
        )
      : freshData.catalog
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both reads keep the host's own repo.list records, and RepoSummary is a view of their fields.
  return rows as RepoSummary[]
}
