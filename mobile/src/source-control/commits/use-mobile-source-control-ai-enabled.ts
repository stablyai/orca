import { useCallback } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
import { normalizeRepoSourceControlAiOverrides } from '../../../../src/shared/source-control/ai/settings/source-control-ai-repo-settings'
import { useHostQuery } from '../../query/host-query'
import {
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT,
  relayedHostRepoCatalogQuery
} from '../../host-screen/catalog/host-list-queries'
import type { HostRepoCatalogRow } from '../../host-screen/host-screen-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'

/** Desktop's Source Control AI switch for this worktree: the repo's override, else the host's setting. */
export function useMobileSourceControlAiEnabled(args: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  executionHost: ExecutionHostId | undefined
  hostEnabled: boolean
}): boolean {
  const { hostId, client, connState, worktreeId, executionHost, hostEnabled } = args
  const exec = executionHost ?? LOCAL_EXECUTION_HOST_ID
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const selectRepoOverride = useCallback(
    (repos: { readonly catalog: readonly HostRepoCatalogRow[] }) => {
      const twins = repos.catalog.filter((candidate) => candidate.id === repoId)
      // The same repo id can live on several hosts; prefer this route's host, else stay on the host switch.
      const repo =
        twins.length === 1
          ? twins[0]
          : twins.find((candidate) => getRepoExecutionHostId(candidate) === exec)
      const repoOverride = repo && 'sourceControlAi' in repo ? repo.sourceControlAi : undefined
      return normalizeRepoSourceControlAiOverrides(repoOverride)?.enabled
    },
    [exec, repoId]
  )
  const { data: repoEnabled } = useHostQuery(
    exec === LOCAL_EXECUTION_HOST_ID ? hostRepoCatalogQuery : relayedHostRepoCatalogQuery,
    { hostId, client },
    { exec },
    NO_HOST_LIST_INPUT,
    { enabled: connState === 'connected', select: selectRepoOverride }
  )
  return repoEnabled ?? hostEnabled
}
