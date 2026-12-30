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
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { hostFilterMatchesHostId } from '../hosts/execution-host-flag'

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
  const { result } = await client.call('projectHostSetup.list')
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
  const { result } = await client.call('projectHostSetup.list')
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
    const { result: status } = await client.call('status.get')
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
