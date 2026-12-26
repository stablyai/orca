import { readRelayedWslHosts } from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedWslDirectCopies } from '../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { isConfirmedStaleFolderPathStatus } from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { resolveExplicitFolderLink } from '../../../../shared/project/host-setup/imported-folder-project-identity'
import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetupExistingFolderArgs } from '../../../../shared/project/project-types'
import { runtimeTargetEnvironmentId } from '../../runtime/rpc/targets/runtime-client-target'
import { readFolderWorkspacePathStatus } from '../folder-workspaces/folder-workspace-path-status-read'
import type { AppState } from '../types'
import { assertNotSshProjectHost, getProjectSetupRuntimeTarget } from './project-host-routing'

/** Pinned before the destination write so both hosts keep one identity and an interrupted link stays retryable. */
export async function pinFolderProjectSource(
  state: AppState,
  args: ProjectHostSetupExistingFolderArgs
): Promise<void> {
  const { projectId, hostId, path } = args
  if (!isRuntimePathAbsolute(path)) {
    throw new Error('Project path must be an absolute path')
  }
  const pathKey = normalizeRuntimePathForComparison(path)
  const destination = state.repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === hostId &&
      normalizeRuntimePathForComparison(repo.path) === pathKey
  )
  if (destination) {
    resolveExplicitFolderLink(destination, args, undefined)
    const currentId = getProjectIdentityKey(destination)
    if (
      currentId !== projectId &&
      state.repos.some(
        (repo) =>
          repo.linkedFolderProjectId === currentId && getRepoExecutionHostId(repo) !== hostId
      )
    ) {
      throw new Error('This folder is already linked to another project.')
    }
  }
  const sources = state.repos.filter(
    (repo) => getRepoExecutionHostId(repo) !== hostId && getProjectIdentityKey(repo) === projectId
  )
  const copies = relayedWslDirectCopies(
    readRelayedWslHosts(),
    state.runtimeEnvironments,
    state.runtimeStatusByEnvironmentId
  )
  const unbound = sources.filter((repo) => {
    if (repo.linkedFolderProjectId) {
      return false
    }
    const host = parseExecutionHostId(getRepoExecutionHostId(repo))
    const direct = host?.kind === 'runtime' && copies.get(host.environmentId)
    return (
      !direct ||
      !sources.some(
        (other) =>
          getRepoExecutionHostId(other) === toRuntimeExecutionHostId(direct) &&
          other.id === repo.id &&
          other.kind === repo.kind &&
          normalizeRuntimePathForComparison(other.path) ===
            normalizeRuntimePathForComparison(repo.path)
      )
    )
  })
  if (!unbound.length && sources.length) {
    return
  }
  const source = unbound[0]
  if (unbound.length !== 1 || source.kind !== 'folder') {
    throw new Error('Cannot identify a unique source folder. Select the project again.')
  }
  const sourceHost = getRepoExecutionHostId(source)
  assertNotSshProjectHost(state, sourceHost)
  // The pin is permanent, so a wrong destination path must fail before it is written.
  const status = await readFolderWorkspacePathStatus(
    { scope: 'path', path },
    runtimeTargetEnvironmentId(getProjectSetupRuntimeTarget(hostId))
  )
  if (isConfirmedStaleFolderPathStatus(status)) {
    throw new Error(
      status.reason === 'missing'
        ? `Folder does not exist: ${path}. Choose an existing folder.`
        : `Path is not a folder: ${path}. Choose a folder instead.`
    )
  }
  const pinned = await state.updateProjectHostSetup({
    setupId: source.id,
    hostId: sourceHost,
    updates: { path: source.path, pinFolderProjectId: projectId }
  })
  if (
    pinned?.repo?.linkedFolderProjectId !== projectId ||
    pinned.repo.id !== source.id ||
    getRepoExecutionHostId(pinned.repo) !== sourceHost
  ) {
    throw new Error('Could not confirm the project identity on the source host.')
  }
}
