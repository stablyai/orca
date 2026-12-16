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
import { resolveExplicitFolderLink } from '../../../../shared/project/host-setup/imported-folder-project-identity'
import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import type {
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupResult
} from '../../../../shared/project/project-types'
import { translate } from '@/i18n/i18n'
import type { AppState } from '../types'
import { assertNotSshProjectHost, prepareProjectHostSetupMutation } from './project-host-routing'

/** Both hosts must keep the same identity even if a checkout later gains a Git remote. */
export async function prepareFolderProjectPin(
  state: AppState,
  args: ProjectHostSetupExistingFolderArgs
): Promise<((result: ProjectHostSetupResult) => Promise<void>) | undefined> {
  const { projectId, hostId, path } = args
  if (!isRuntimePathAbsolute(path)) {
    throw new Error(translate('folderLink.absolutePath', 'Project path must be an absolute path'))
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
    throw new Error(
      translate(
        'folderLink.ambiguousSource',
        'Cannot identify a unique source folder. Select the project again.'
      )
    )
  }
  const sourceHost = getRepoExecutionHostId(source)
  assertNotSshProjectHost(state, sourceHost)
  const pin = {
    setupId: source.id,
    hostId: sourceHost,
    updates: { path: source.path, pinFolderProjectId: projectId }
  }
  await prepareProjectHostSetupMutation(state.projectHostSetups, pin, true)
  return async (result) => {
    if (
      result.repo.linkedFolderProjectId !== projectId ||
      result.setup.projectId !== projectId ||
      result.setup.setupState !== 'ready'
    ) {
      throw new Error(
        translate(
          'folderLink.destinationFailed',
          'Could not confirm the folder link on the destination host.'
        )
      )
    }
    try {
      const pinned = await state.updateProjectHostSetup(pin)
      if (
        pinned?.repo?.linkedFolderProjectId !== projectId ||
        pinned.repo.id !== source.id ||
        getRepoExecutionHostId(pinned.repo) !== sourceHost
      ) {
        throw new Error('Could not confirm the project identity on the source host.')
      }
    } catch (cause) {
      throw new Error(
        translate(
          'folderLink.sourceFailed',
          'The destination was added, but the source link could not be confirmed. Reconnect the source and retry this setup.'
        ),
        { cause }
      )
    }
  }
}
