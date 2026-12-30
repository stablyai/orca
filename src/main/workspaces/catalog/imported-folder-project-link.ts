import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  assertImportedFolderRemoteMatchesProject,
  importedFolderOriginNamesProject,
  resolveExplicitFolderLink,
  resolveImportedFolderProjectLink
} from '../../../shared/project/host-setup/imported-folder-project-identity'
import {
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
  proveOriginIsNotFork: (repo: Repo, projectId: string) => Promise<boolean>
}

/** The setups that linked each row, named by their arguments object. Two are enough to know another one did. */
const setupsByRow = new Map<string, Set<ProjectHostSetupExistingFolderArgs>>()

function rowKey(repo: Repo): string {
  return `${getRepoExecutionHostId(repo)}\0${repo.id}`
}

function recordLink(repo: Repo, setup: ProjectHostSetupExistingFolderArgs): void {
  const setups = setupsByRow.get(rowKey(repo)) ?? new Set()
  setupsByRow.set(rowKey(repo), setups)
  if (setups.size < 2) {
    setups.add(setup)
  }
}

/** Removes the row a failed setup added, unless another setup linked it while this one was waiting. */
export function rollbackUnclaimedRegistration(
  store: RuntimeStore | null,
  repo: Repo,
  /** The same object this setup passed to `linkImportedFolderToProject`. */
  setup: ProjectHostSetupExistingFolderArgs
): void {
  const host = getRepoExecutionHostId(repo)
  const setups = setupsByRow.get(rowKey(repo))
  const linkedByThis = setups?.has(setup) === true
  if (setups && setups.size > (linkedByThis ? 1 : 0)) {
    return
  }
  const current = store
    ?.getRepos()
    .find((entry) => entry.id === repo.id && getRepoExecutionHostId(entry) === host)
  if (
    current &&
    current.path === repo.path &&
    // Project settings can link a row too.
    (linkedByThis ||
      (!current.linkedFolderProjectId &&
        current.projectHostSetupMethod === repo.projectHostSetupMethod))
  ) {
    setupsByRow.delete(rowKey(repo))
    store?.removeProjectForHost(current, 'automatic')
  }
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
  recordLink(updated, args)
  if (getProjectIdentityKey(updated) !== args.projectId) {
    throw new Error('Imported folder does not match the selected project identity.')
  }
  if (!linkedFolderProjectId && (!needsEvidence || !metadataFinished)) {
    metadata.enqueueRepositoryMetadata([updated])
  }
  return updated
}
