import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import { hasReachedAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { findProjectHostSetup } from '../../shared/project/host-setup/project-host-setup-target'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetupExistingFolderArgs } from '../../shared/project/project-types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { hostFilterMatchesHostId } from '../hosts/execution-host-flag'

export async function callProjectHostSetup<Method extends TypedReplyMethod>(
  client: HandlerContext['client'],
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export async function callProjectHostSetup(
  client: HandlerContext['client'],
  method: TypedReplyMethod,
  params?: unknown
): Promise<RuntimeRpcSuccess<unknown>> {
  try {
    // Preserve absent params; explicitly passing undefined changes the request shape.
    return params === undefined
      ? await client.call<unknown>(method)
      : await client.call<unknown>(method, params)
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_68)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support project host setup yet. Update Orca on the server and try again.'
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
  return client.isRemote ? hostId : await readSetupHostId(client, setupId, hostId)
}

/** The host a setup belongs to: `hostId` when the caller named one, else the server's record. */
export async function readSetupHostId(
  client: HandlerContext['client'],
  setupId: string,
  hostId: ExecutionHostId | undefined
): Promise<ExecutionHostId | undefined> {
  if (hostId !== undefined) {
    return hostId
  }
  const { result } = await callProjectHostSetup(client, 'projectHostSetup.list')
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
  const { result } = await callProjectHostSetup(client, 'projectHostSetup.list')
  const host = parseExecutionHostId(hostId)
  const pathKey = normalizeRuntimePathForComparison(path)
  const ownSetup =
    host !== null &&
    result.setups.find(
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
      'This project has no folder set up at that path on this host. Run `orca project setups` with the same --project and --host to see its folders. To link a folder project to another host, use the Orca app.'
    )
  }
  // These releases persist a cross-host source pin even for a folder’s own registration.
  if (projectId === getProjectIdentityKey({ id: ownSetup.repoId })) {
    const { result: status } = await callProjectHostSetup(client, 'status.get')
    const version = status.appVersion
    if (
      version &&
      hasReachedAppVersion(version, '1.4.312') &&
      !hasReachedAppVersion(version, '1.4.317')
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Running setup again can disable automatic Git detection for this folder. Update the Orca server to 1.4.317 or later and try again.'
      )
    }
  }
}
