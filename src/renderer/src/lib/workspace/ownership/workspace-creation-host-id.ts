import { resolveOwner } from './resolve-owner'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/** The host a new workspace derived from `worktreeId` belongs on; a project two hosts publish refuses a host-less create. */
export function workspaceCreationHostId(
  state: Parameters<typeof resolveOwner>[0],
  worktreeId: string
): ExecutionHostId | undefined {
  const owner = resolveOwner(state, { workspaceId: worktreeId })
  if (owner.kind !== 'resolved') {
    return undefined
  }
  const { endpoint, at } = owner.owner
  return endpoint.kind === 'environment' ? toRuntimeExecutionHostId(endpoint.environmentId) : at
}
