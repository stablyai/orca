import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  assertImportedFolderRemoteMatchesProject,
  importedFolderOriginNamesProject,
  resolveExplicitFolderLink,
  resolveImportedFolderProjectLink
} from '#shared/project/host-setup/imported-folder-project-identity'
import {
  getProjectIdentityKey,
  getProjectIdForProviderIdentity,
  hasProjectRemoteIdentity
} from '#shared/project/host-setup/project-host-setup-projection'
import type {
  ProjectHostSetupExistingFolderArgs,
  ProjectProviderIdentity
} from '#shared/project/project-types'
import { splitGitRemoteKey } from '#shared/git/remotes/git-remote-identity'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { fetchGitHubForkParent } from '../../github/client/fetch/repo-slug-upstream'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { assertWslMoveHostSetupWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { readCurrentGitRemoteIdentity, readGitRemoteIdentities } from './repo-git-remote-identity'
import { noteProjectRowLinked } from '../../persistence/tracking-repos/project-add-claims'

export type RepositoryMetadataOwner = {
  enqueueRepositoryMetadata: (repos: readonly Repo[]) => void
  resolveRepositoryMetadata: (repo: Repo) => Promise<boolean>
  proveOriginIsNotFork: (repo: Repo, projectId: string) => Promise<boolean>
}

/** A folder project stores no remote, so this asks the checkout that a Git setup named. */
async function assertCheckoutMatchesProject(
  path: string,
  provider: ProjectProviderIdentity
): Promise<void> {
  const remotes = await readGitRemoteIdentities(path)
  const slug = `${provider.owner}/${provider.repo}`.toLowerCase()
  // Hosts are not compared: an SSH alias or a custom Enterprise host can name the same server.
  if (remotes.some((remote) => splitGitRemoteKey(remote.canonicalKey, String)?.tail === slug)) {
    return
  }
  const parent = await fetchGitHubForkParent(path)
  if (
    parent &&
    getProjectIdForProviderIdentity({ provider: 'github', ...parent }) ===
      getProjectIdForProviderIdentity(provider)
  ) {
    return
  }
  assertImportedFolderRemoteMatchesProject({ gitRemoteIdentity: remotes[0] ?? null }, provider)
}

export async function linkImportedFolderToProject(
  getStore: () => RuntimeStore | null,
  initialRepo: Repo,
  folderRemote: Pick<Repo, 'gitRemoteIdentity'>,
  args: ProjectHostSetupExistingFolderArgs,
  metadata: RepositoryMetadataOwner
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
  const project = store.getProjects().find((entry) => entry.id === args.projectId)
  const provider = project?.providerIdentity ?? args.projectProviderIdentity
  const selectedProvider =
    provider && getProjectIdForProviderIdentity(provider) === args.projectId ? provider : undefined
  let repo = currentRow()
  const linkedFolderProjectId = resolveExplicitFolderLink(repo, args, project)
  if (
    selectedProvider &&
    args.kind !== 'folder' &&
    isFolderRepo(repo) &&
    getProjectIdentityKey(repo) !== args.projectId
  ) {
    await assertCheckoutMatchesProject(repo.path, selectedProvider)
    repo = currentRow()
  }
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
    // The saved null may describe an older origin, so only fresh evidence rules out a fork.
    const originIsProvenNonFork =
      repo.upstream === null &&
      selectedProvider !== undefined &&
      importedFolderOriginNamesProject(folderRemote, args.projectId) &&
      (await metadata.proveOriginIsNotFork(repo, args.projectId))
    repo = currentRow()
    Object.assign(
      updates,
      resolveImportedFolderProjectLink(
        { ...repo, ...updates, ...folderRemote },
        args.projectId,
        selectedProvider,
        originIsProvenNonFork && repo.upstream === null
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
  noteProjectRowLinked(updated, updates.linkedFolderProjectId)
  if (getProjectIdentityKey(updated) !== args.projectId) {
    throw new Error('Imported folder does not match the selected project identity.')
  }
  if (!linkedFolderProjectId && (!needsEvidence || !metadataFinished)) {
    metadata.enqueueRepositoryMetadata([updated])
  }
  return updated
}
