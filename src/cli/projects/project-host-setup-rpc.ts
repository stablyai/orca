import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { findProjectHostSetup } from '../../shared/project/host-setup/project-host-setup-target'
import type { ProjectHostSetup } from '../../shared/project/project-types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export async function callProjectHostSetup<TResult>(
  client: HandlerContext['client'],
  method: string,
  params?: unknown
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    // Preserve absent params; explicitly passing undefined changes the request shape.
    return params === undefined
      ? await client.call<TResult>(method)
      : await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quibo server does not support project host setup yet. Update Quibo on the server and try again.'
      )
    }
    throw error
  }
}

// Without --host the server updates the first setup with this id, so that setup's host owns --path.
export async function getSetupUpdatePathHostId(
  client: HandlerContext['client'],
  setupId: string,
  hostId: ExecutionHostId | undefined
): Promise<ExecutionHostId | undefined> {
  if (hostId !== undefined || client.isRemote) {
    return hostId
  }
  const { result } = await callProjectHostSetup<{ setups: ProjectHostSetup[] }>(
    client,
    'projectHostSetup.list'
  )
  return findProjectHostSetup(result.setups, { setupId })?.hostId
}
