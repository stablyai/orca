import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { resolveExplicitFolderLink } from '../../../../shared/project/host-setup/imported-folder-project-identity'
import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetupExistingFolderArgs } from '../../../../shared/project/project-types'
import type { AppState } from '../types'
import { assertNotSshProjectHost, getProjectSetupRuntimeTarget } from './project-host-routing'

/** Both hosts must keep the same identity even if a checkout later gains a Git remote. */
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
  const unbound = sources.filter((repo) => !repo.linkedFolderProjectId)
  if (!unbound.length && sources.length) {
    return
  }
  const source = unbound[0]
  if (unbound.length !== 1 || source.kind !== 'folder') {
    throw new Error('Cannot identify a unique source folder. Select the project again.')
  }
  const sourceHost = getRepoExecutionHostId(source)
  assertNotSshProjectHost(state, sourceHost)
  const target = getProjectSetupRuntimeTarget(hostId)
  const status = await state.fetchFolderWorkspacePathStatus(
    { scope: 'path', path, onSelectedHost: true },
    {
      force: true,
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
    }
  )
  if (status?.reason === 'missing' || status?.reason === 'not-directory') {
    throw new Error(`Choose an existing folder on the selected host: ${path}`)
  }
  if (!status?.exists) {
    throw new Error(
      'Could not verify the destination folder. Check the host connection and try again.'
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
