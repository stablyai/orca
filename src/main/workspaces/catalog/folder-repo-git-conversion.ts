import { realpath } from 'node:fs/promises'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../../shared/project/project-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  getGitRepoRootAsync,
  inspectGitRepoAccessAsync
} from '../../git/repositories/discovery/repo-detection'
import { findExtraFolderWorkspaceIds } from './folder-workspace-meta-presence'
import { findProjectHostSetup } from '../../../shared/project/host-setup/project-host-setup-target'
import {
  findWslHostWindowsDrivePath,
  refuseWslHostWindowsDrivePath
} from '../../runtime/terminal/launch/wsl-host-windows-drive-guard'
import { relocateProjectPath, type RelocateProjectPathStore } from './relocate-project-path'

export type FolderToGitConversion = {
  updates: Pick<Repo, 'folderUpgradeGitRootPath'>
  /** Git spells the root exactly as the project does, so its external worktrees can be told apart. */
  rootSpellingMatches: boolean
}

async function resolveRealPath(pathValue: string): Promise<string> {
  try {
    return await realpath(pathValue)
  } catch {
    return pathValue
  }
}

/** Require the project itself to be the Git root; stamp Git’s spelling to preserve workspace ids. */
export async function inspectFolderToGitConversion(
  repoPath: string
): Promise<{ conversion: FolderToGitConversion | null; ownershipError?: string }> {
  // A WSL host's Windows-drive folder is agents-only: never a Git project, whatever .git it holds.
  if (await findWslHostWindowsDrivePath(repoPath)) {
    return { conversion: null }
  }
  const { isRepo, ownershipError } = await inspectGitRepoAccessAsync(repoPath)
  if (!isRepo) {
    return { conversion: null, ownershipError }
  }
  const gitRoot = await getGitRepoRootAsync(repoPath)
  const [resolvedGitRoot, resolvedRepoPath] = await Promise.all([
    resolveRealPath(gitRoot),
    resolveRealPath(repoPath)
  ])
  if (
    normalizeRuntimePathForComparison(resolvedGitRoot) !==
    normalizeRuntimePathForComparison(resolvedRepoPath)
  ) {
    return { conversion: null }
  }
  return {
    conversion: {
      updates: { folderUpgradeGitRootPath: gitRoot },
      rootSpellingMatches:
        normalizeRuntimePathForComparison(gitRoot) === normalizeRuntimePathForComparison(repoPath)
    }
  }
}

/** Prove local folder-to-Git changes before writing; SSH projects cannot be probed here. */
export async function proveRepoKindChange(
  repo: Repo | undefined,
  nextKind: Repo['kind'] | undefined,
  allowRuntimeHost = false
): Promise<Pick<Repo, 'folderUpgradeGitRootPath'>> {
  if (!repo || nextKind !== 'git' || !isFolderRepo(repo) || repo.connectionId) {
    return {}
  }
  const hostId = getRepoExecutionHostId(repo)
  if (
    hostId !== LOCAL_EXECUTION_HOST_ID &&
    !(allowRuntimeHost && parseExecutionHostId(hostId)?.kind === 'runtime')
  ) {
    return {}
  }
  // Every explicit folder-to-Git path (repo.update, projectHostSetup.update) proves here first.
  await refuseWslHostWindowsDrivePath(repo.path)
  const { conversion, ownershipError } = await inspectFolderToGitConversion(repo.path)
  if (!conversion) {
    throw new Error(
      ownershipError ??
        `${repo.path} isn't the top folder of a Git repository, so this project's type was not changed.`
    )
  }
  return conversion.updates
}

/** Recheck the selected row after Git yields, then apply the synchronous write to that row. */
export async function commitProvenRepoKindChange<T>(
  store: Pick<Store, 'getRepos'>,
  repo: Repo,
  commit: (proven: Pick<Repo, 'folderUpgradeGitRootPath'>) => T,
  allowRuntimeHost = false
): Promise<T> {
  const proven = await proveRepoKindChange(repo, 'git', allowRuntimeHost)
  const current = store
    .getRepos()
    .find(
      (entry) =>
        entry.id === repo.id && getRepoExecutionHostId(entry) === getRepoExecutionHostId(repo)
    )
  if (!current || current.path !== repo.path || !isFolderRepo(current)) {
    throw new Error(
      'The project changed while Orca was checking it, so its type was not changed. Try again.'
    )
  }
  return commit(proven)
}

type ProjectHostSetupStore = Pick<Store, 'getRepos' | 'updateRepo'> &
  Partial<
    Pick<
      RelocateProjectPathStore,
      | 'getProjects'
      | 'getSettings'
      | 'relocateProjectPath'
      | 'setPendingProjectChatRelocation'
      | 'flushPendingOrThrowAsync'
    >
  > & {
    getProjectHostSetups?: Store['getProjectHostSetups']
    updateProjectHostSetup?: Store['updateProjectHostSetup']
  }

/** Stamp the proven root immediately after setup succeeds, with no intervening await. */
export async function updateProjectHostSetupWithProvenKind(
  store: ProjectHostSetupStore,
  updateSetup: Store['updateProjectHostSetup'],
  args: ProjectHostSetupUpdateArgs,
  allowRuntimeHost = false,
  notifyWorktreeFolderRenamed?: (repoId: string, oldId: string, newId: string) => void,
  prepareChats?: () => Promise<void>
): Promise<ProjectHostSetupUpdateResult | null> {
  const setup = findProjectHostSetup(store.getProjectHostSetups?.() ?? [], args)
  const repo = setup?.repoId
    ? store
        .getRepos()
        .find(
          (entry) => entry.id === setup.repoId && getRepoExecutionHostId(entry) === setup.hostId
        )
    : undefined
  if (
    repo &&
    args.updates.path !== undefined &&
    (args.updates.path !== repo.path || repo.pendingChatRelocation) &&
    notifyWorktreeFolderRenamed
  ) {
    return relocateProjectPath(store, repo, args, notifyWorktreeFolderRenamed, prepareChats)
  }
  if (args.updates.kind !== 'git') {
    return updateSetup(args)
  }
  if (!repo || !isFolderRepo(repo)) {
    return updateSetup(args)
  }
  return commitProvenRepoKindChange(
    store,
    repo,
    (proven) => {
      const result = updateSetup(args)
      if (!result?.repo || !proven.folderUpgradeGitRootPath) {
        return result
      }
      const stamped = store.updateRepo(result.repo, proven)
      return stamped ? { ...result, repo: stamped } : result
    },
    allowRuntimeHost
  )
}

/** Recheck after Git yields: new folder workspaces may prevent conversion of a finished clone. */
export async function resolveClonedFolderConversion(
  store: Pick<Store, 'getAllWorktreeMeta'>,
  repo: Repo
): Promise<Pick<Repo, 'folderUpgradeGitRootPath'> | null> {
  const hasOtherWorkspaces = (): boolean =>
    findExtraFolderWorkspaceIds(repo, store.getAllWorktreeMeta()).length > 0
  if (!isFolderRepo(repo) || hasOtherWorkspaces()) {
    return null
  }
  const { conversion } = await inspectFolderToGitConversion(repo.path)
  return conversion && !hasOtherWorkspaces() ? conversion.updates : null
}
