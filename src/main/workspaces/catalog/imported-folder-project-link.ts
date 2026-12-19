import {
  azureSetupTransport,
  canLinkAzureProject,
  matchesAzureProjectUrl
} from '../../../shared/project/host-setup/azure-setup-remote'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  assertImportedFolderRemoteMatchesProject,
  resolveExplicitFolderLink,
  resolveImportedFolderProjectLink
} from '../../../shared/project/host-setup/imported-folder-project-identity'
import {
  GIT_REMOTE_PROJECT_ID_PREFIX,
  getProjectIdentityKey,
  getProjectIdForProviderIdentity,
  hasProjectRemoteIdentity
} from '../../../shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetupExistingFolderArgs } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { assertWslMoveHostSetupWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { readCurrentGitRemoteIdentity } from './repo-git-remote-identity'

export type RepositoryMetadataOwner = {
  enqueueRepositoryMetadata: (repos: readonly Repo[]) => void
  resolveRepositoryMetadata: (repo: Repo) => Promise<boolean>
}

/** A concurrent import can claim a new registration while its creator is awaiting metadata. */
export function rollbackUnclaimedRegistration(store: RuntimeStore | null, repo: Repo): void {
  const host = getRepoExecutionHostId(repo)
  const current = store
    ?.getRepos()
    .find((entry) => entry.id === repo.id && getRepoExecutionHostId(entry) === host)
  if (
    current &&
    current.path === repo.path &&
    !current.linkedFolderProjectId &&
    !current.linkedAzureRemoteKey &&
    current.projectHostSetupMethod === repo.projectHostSetupMethod
  ) {
    store?.removeProjectForHost?.(current)
  }
}

export async function linkImportedFolderToProject(
  getStore: () => RuntimeStore | null,
  initialRepo: Repo,
  folderRemote: Pick<Repo, 'gitRemoteIdentity'>,
  args: ProjectHostSetupExistingFolderArgs,
  metadata: RepositoryMetadataOwner,
  created = false
): Promise<Repo> {
  const store = getStore()
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  const currentRow = (): Repo => {
    const repo = store
      .getRepos()
      .find(
        (entry) =>
          entry.id === initialRepo.id &&
          getRepoExecutionHostId(entry) === getRepoExecutionHostId(initialRepo)
      )
    if (
      getStore() !== store ||
      !repo ||
      repo.path !== initialRepo.path ||
      repo.kind !== initialRepo.kind
    ) {
      throw new Error(`Project setup repo disappeared before it could be linked: ${initialRepo.id}`)
    }
    assertWslMoveHostSetupWritable(store, {
      projectId: args.projectId,
      hostId: getRepoExecutionHostId(repo),
      repoId: repo.id
    })
    return repo
  }
  const project = store.getProjects?.().find((entry) => entry.id === args.projectId)
  const provider = project?.providerIdentity ?? args.projectProviderIdentity
  const selectedProvider =
    provider && getProjectIdForProviderIdentity(provider) === args.projectId ? provider : undefined
  let repo = currentRow()
  const linkedFolderProjectId = resolveExplicitFolderLink(repo, args, project)
  // Legacy icon-only matches keep their existing acceptance without a new probe or stamp.
  const legacyMatch =
    getProjectIdentityKey(repo) === args.projectId &&
    repo.repoIcon?.type === 'image' &&
    repo.repoIcon.source === 'github' &&
    !hasProjectRemoteIdentity({ gitRemoteIdentity: folderRemote.gitRemoteIdentity })
  const needsEvidence = !!selectedProvider && repo.upstream === undefined && !legacyMatch
  let metadataFinished = false
  if (needsEvidence) {
    metadataFinished = await metadata.resolveRepositoryMetadata(repo)
    repo = currentRow()
    folderRemote = await readCurrentGitRemoteIdentity({ ...repo, ...folderRemote })
    repo = currentRow()
  }
  const updates: Partial<Repo> = {
    projectHostSetupMethod: args.setupMethod ?? 'imported-existing-folder',
    ...(linkedFolderProjectId ? { linkedFolderProjectId } : {})
  }
  const keepsCurrentIdentity =
    repo.upstream !== undefined && getProjectIdentityKey(repo) === args.projectId
  if (needsEvidence && !keepsCurrentIdentity) {
    updates.gitRemoteIdentity = folderRemote.gitRemoteIdentity
  }
  // Never merge an existing registration and its settings into a different project.
  const remote = folderRemote.gitRemoteIdentity
  const linkedAzureKey =
    repo.linkedAzureRemoteKey &&
    args.projectId === `${GIT_REMOTE_PROJECT_ID_PREFIX}${repo.linkedAzureRemoteKey}`
      ? repo.linkedAzureRemoteKey
      : undefined
  if (linkedAzureKey) {
    // The checkout's origin can change between refreshes, including just its port or transport.
    if (
      remote?.remoteName !== 'origin' ||
      !matchesAzureProjectUrl(remote.remoteUrl, linkedAzureKey, true)
    ) {
      throw new Error('Imported folder does not match the selected project identity.')
    }
    updates.gitRemoteIdentity = remote
  } else if (
    created &&
    repo.kind !== 'folder' &&
    remote &&
    (!repo.gitRemoteIdentity || repo.gitRemoteIdentity.remoteUrl === remote.remoteUrl) &&
    !repo.linkedAzureRemoteKey &&
    args.projectId.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)
  ) {
    const key = args.projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
    // Only a setup caller can describe a source on another host. Local evidence always wins.
    const transport = project
      ? azureSetupTransport(project.gitRemoteIdentity, key)
      : args.projectAzureTransport
    if (canLinkAzureProject(remote, key, transport)) {
      updates.gitRemoteIdentity = remote
      updates.linkedAzureRemoteKey = key
    }
  }
  const candidate = { ...repo, ...updates }
  const projectedId = getProjectIdentityKey(candidate)
  if (
    projectedId === args.projectId &&
    needsEvidence &&
    repo.upstream === undefined &&
    selectedProvider
  ) {
    assertImportedFolderRemoteMatchesProject(folderRemote, selectedProvider)
  }
  if (projectedId !== args.projectId) {
    Object.assign(
      updates,
      resolveImportedFolderProjectLink(
        { ...candidate, ...folderRemote },
        args.projectId,
        selectedProvider
      )
    )
  } else if (needsEvidence && repo.upstream === undefined) {
    // This successful explicit origin choice is terminal; ordinary failed probes stay unknown.
    updates.upstream = null
  }
  if (getProjectIdentityKey({ ...repo, ...updates }) !== args.projectId) {
    throw new Error('Imported folder does not match the selected project identity.')
  }
  const updated = store.updateRepo(repo, updates)
  if (!updated) {
    throw new Error(`Project setup repo disappeared before it could be linked: ${repo.id}`)
  }
  if (getProjectIdentityKey(updated) !== args.projectId) {
    throw new Error('Imported folder does not match the selected project identity.')
  }
  if (!linkedFolderProjectId && (!needsEvidence || !metadataFinished)) {
    metadata.enqueueRepositoryMetadata([updated])
  }
  return updated
}
