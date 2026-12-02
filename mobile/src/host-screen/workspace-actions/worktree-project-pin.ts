import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rpcClientForExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreeProjectPinWrite } from '../host-screen-operations'

/** Pins a row to the top of its project at the row's owner; the desktop feed shows the new order.
 * Resolves false when the write was refused or never reached the desktop. */
export async function toggleWorktreeProjectPin(
  client: RpcClient | null,
  hostCapabilities: readonly string[],
  row: Worktree
): Promise<boolean> {
  const rowClient = client && rpcClientForExecutionHost(client, hostCapabilities, row.hostId)
  if (!rowClient) {
    return false
  }
  try {
    const reply = await worktreeProjectPinWrite.request(rowClient, {
      worktree: `id:${row.worktreeId}`,
      isPinnedInProject: row.isPinnedInProject !== true
    })
    return worktreeProjectPinWrite.interpret(reply).accepted
  } catch {
    return false
  }
}
