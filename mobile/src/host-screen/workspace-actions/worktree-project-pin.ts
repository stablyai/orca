import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreeProjectPinWrite } from '../host-screen-operations'

/** Pins a row to the top of its project at the row's owner; the desktop feed shows the new order. */
export function toggleWorktreeProjectPin(
  client: RpcClient | null,
  hostCapabilities: readonly string[],
  row: Worktree
): void {
  const rowClient = client && rpcClientForExecutionHost(client, hostCapabilities, row.hostId)
  if (!rowClient) {
    return
  }
  void worktreeProjectPinWrite
    .request(rowClient, {
      worktree: `id:${row.worktreeId}`,
      isPinnedInProject: row.isPinnedInProject !== true
    })
    .catch(() => {})
}
