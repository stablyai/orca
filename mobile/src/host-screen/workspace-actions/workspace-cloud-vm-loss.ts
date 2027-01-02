import * as z from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { vmWorkspacesLeft } from '#shared/remote-runtime/ephemeral-vm-store/vm-workspaces-left'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

const vmWorkspacesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.cloud-vm-workspaces',
    method: 'worktree.list',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'vm-workspaces',
      z.object({
        truncated: z.boolean().optional(),
        worktrees: z.array(
          z.object({
            id: z.string(),
            isMainWorktree: z.boolean().optional(),
            removing: z.boolean().optional()
          })
        )
      })
    )
  })
)

const vmWorkspacesQuery = defineHostQuery({
  family: 'worktree.list.cloudVm',
  staleTime: 0,
  fetch: async (client: RpcClient) =>
    vmWorkspacesRead.interpret(await vmWorkspacesRead.request(client, {}))
})

/** True when deleting this row destroys its cloud VM: the VM names no other workspace, or hasn't answered. */
export function useDeletesCloudVm(args: {
  hostId: string
  rowClient: RpcClient | null
  routeHost: ExecutionHostId | undefined
  row: Worktree
}): boolean {
  const { hostId, rowClient, routeHost, row } = args
  const destroys = row.recipeEnvironment !== undefined && row.recipeEnvironment.destroys !== false
  const listing = useHostQuery(
    vmWorkspacesQuery,
    { hostId, client: destroys ? rowClient : null },
    { exec: routeHost ?? LOCAL_EXECUTION_HOST_ID },
    {}
  )
  if (!destroys || listing.isFetching || !listing.data) {
    return destroys
  }
  return !vmWorkspacesLeft(listing.data, new Set([row.worktreeId]))?.length
}
