import { useHostQuery } from '../query/host-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { relaysToServers } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import {
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery
} from '../host-screen/catalog/host-list-queries'

type ServerWorktreeRow = Pick<
  Worktree,
  'path' | 'repoId' | 'branch' | 'hostId' | 'lastActivityAt' | 'isArchived'
>

const NO_ROWS: readonly ServerWorktreeRow[] = []

// Relayed server workspaces omitted from the desktop's own catalog.
export function useHostServerWorktreeRows(
  client: RpcClient | null,
  connected: boolean,
  hostId: string,
  hostCapabilities: readonly string[]
): readonly ServerWorktreeRow[] {
  const { data } = useHostQuery(
    hostServerWorkspacesQuery,
    { hostId, client },
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(hostCapabilities),
    {
      enabled:
        Boolean(hostId) && connected && client !== null && relaysToServers(client, hostCapabilities)
    }
  )
  return data?.worktrees ?? NO_ROWS
}
