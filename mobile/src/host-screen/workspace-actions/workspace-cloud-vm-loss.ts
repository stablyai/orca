import * as z from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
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

// Delete waits this long for the VM; then the sheet warns.
const ANSWER_LIMIT_MS = 2_000

async function readVmWorkspaces(client: RpcClient) {
  const read = vmWorkspacesRead.request(client, {}).then(vmWorkspacesRead.interpret)
  const answer = await withTimeoutResult(read, ANSWER_LIMIT_MS)
  return answer.ok ? answer.value : null
}

function destroysCloudVm(row: Worktree): boolean {
  return row.recipeEnvironment !== undefined && row.recipeEnvironment.destroys !== false
}

const vmWorkspacesQuery = defineHostQuery({
  family: 'worktree.list.cloudVm',
  staleTime: 0,
  // Null takes an earlier answer's place, so a read that failed or came late never hides the warning.
  fetch: readVmWorkspaces
})

/** `none`: this row can't take a VM along. `kept`: the VM names another workspace. */
type CloudVmLoss = 'none' | 'checking' | 'kept' | 'lost'

export function useCloudVmLoss(args: {
  hostId: string
  rowClient: RpcClient | null
  routeHost: ExecutionHostId | undefined
  row: Worktree
}): CloudVmLoss {
  const { hostId, rowClient, routeHost, row } = args
  const destroys = destroysCloudVm(row)
  const listing = useHostQuery(
    vmWorkspacesQuery,
    { hostId, client: destroys ? rowClient : null },
    { exec: routeHost ?? LOCAL_EXECUTION_HOST_ID },
    {}
  )
  if (!destroys) {
    return 'none'
  }
  if (rowClient && listing.isFetching) {
    return 'checking'
  }
  const left =
    rowClient && listing.data && vmWorkspacesLeft(listing.data, new Set([row.worktreeId]))
  return left?.length ? 'kept' : 'lost'
}

/** Workspaces whose last answered question said that their cloud VM goes. */
const acceptedLosses = new Set<string>()
const workspaceKey = (hostId: string, row: Worktree): string =>
  JSON.stringify([hostId, row.hostId, row.worktreeId])

export function rememberCloudVmAnswer(hostId: string, row: Worktree, lost: boolean): void {
  if (lost) {
    acceptedLosses.add(workspaceKey(hostId, row))
  } else {
    acceptedLosses.delete(workspaceKey(hostId, row))
  }
}

export function wasCloudVmLossAccepted(hostId: string, row: Worktree): boolean {
  return acceptedLosses.has(workspaceKey(hostId, row))
}

/** The rule at every Delete whose question didn't name the VM: asks the VM whether it goes now. */
export async function losesCloudVm(rowClient: RpcClient | null, row: Worktree): Promise<boolean> {
  if (!destroysCloudVm(row)) {
    return false
  }
  const listing = rowClient && (await readVmWorkspaces(rowClient))
  return !listing || !vmWorkspacesLeft(listing, new Set([row.worktreeId]))?.length
}
