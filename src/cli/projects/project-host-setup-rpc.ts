import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { findProjectHostSetup } from '../../shared/project/host-setup/project-host-setup-target'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isRepoKeyedProjectId } from '../../shared/project/host-setup/project-host-setup-projection'
import type {
  ProjectHostSetup,
  ProjectHostSetupExistingFolderArgs
} from '../../shared/project/project-types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { hostFilterMatchesHostId } from '../hosts/execution-host-flag'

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

// The CLI cannot pin a source folder, so it only re-runs setup for a folder the project already holds.
export async function assertCliCanSetUpFolder(
  client: HandlerContext['client'],
  { projectId, hostId, path, kind }: ProjectHostSetupExistingFolderArgs
): Promise<void> {
  if (kind !== 'folder' || !isRepoKeyedProjectId(projectId)) {
    return
  }
  const { result } = await callProjectHostSetup<{ setups: ProjectHostSetup[] }>(
    client,
    'projectHostSetup.list'
  )
  const host = parseExecutionHostId(hostId)
  const pathKey = normalizeRuntimePathForComparison(path)
  const ownSetup =
    host !== null &&
    result.setups.some(
      (setup) =>
        setup.projectId === projectId &&
        hostFilterMatchesHostId(host, setup.hostId) &&
        setup.setupState === 'ready' &&
        setup.repoId !== '' &&
        normalizeRuntimePathForComparison(setup.path) === pathKey
    )
  if (!ownSetup) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This project has no folder set up at that path on this host. Run `orca project setups` with the same --project and --host to see its folders. To link a folder project to another host, use the Quibo app.'
    )
  }
}
