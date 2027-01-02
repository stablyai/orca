import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { inspectGitRepoForRegistrationAsync } from '../../git/repositories/discovery/repo-detection'
import { gitRepoAccessDenied } from '../../git/repositories/discovery/git-repo-access-denied'
import { getRepoName } from '../../git/repositories/repository-name'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { findProjectAtSameRealPath } from '../../workspaces/catalog/project-realpath-identity'
import { matchLinkedWorktreeMainCheckout } from '../../workspaces/catalog/linked-worktree-main-checkout'
import { detectRepoLocalMetadata } from '../../repository-icons/repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'
import { describeWslUncAccessDenied } from '../../wsl/filesystem/wsl-unc-access-denied'
import { createLocalProjectRecord } from '../../workspaces/catalog/local-project-record'
import { hasGitMarker } from '../../runtime/files/server-browse/browse-git-repo-marker'
import { relistHiddenProject } from '../../persistence/tracking-repos/relist-hidden-project'
import { reopenProjectAsFolder } from '../../workspaces/catalog/reopen-project-as-folder'
import { errorMessage } from '#shared/errors/error-message'
import {
  admitProjectFolder,
  type ProjectFolderAdmission
} from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { withoutWin32Namespace } from '../../filesystem/win32-namespaced-project-path'

export async function addLocalRepoFromPath(
  store: Store,
  requestedPath: string,
  kind: 'git' | 'folder' = 'git',
  displayName?: string,
  options?: { preserveExistingKind?: boolean; keepFolderKind?: boolean; hidden?: boolean }
): Promise<{ repo: Repo; alreadyExisted: boolean } | { error: string }> {
  const repoKind = kind === 'folder' ? 'folder' : 'git'
  const relist = (repo: Repo): Repo =>
    (options?.hidden ? null : relistHiddenProject(store, repo)) ?? repo
  let admitted: ProjectFolderAdmission
  try {
    admitted = await admitProjectFolder(store, withoutWin32Namespace(requestedPath))
  } catch (error) {
    return { error: errorMessage(error) }
  }
  if (admitted.saved) {
    return { repo: relist(admitted.saved), alreadyExisted: true }
  }
  const path = admitted.folder
  if (repoKind === 'git') {
    await awaitWindowsHostGitEnvironmentReady({ cwd: path })
  }
  const gitInfo = repoKind === 'git' ? await inspectGitRepoForRegistrationAsync(path) : null
  if (gitInfo && !gitInfo.isRepo) {
    return {
      error:
        gitInfo.ownershipError ??
        (await describeWslUncAccessDenied(path, store.getSettings())) ??
        (await gitRepoAccessDenied(path))?.message ??
        `Not a valid git repository: ${path}`
    }
  }

  const resolvedPath = gitInfo?.rootPath ?? path
  const pathKey = normalizeRuntimePathForComparison(path)
  const reopen = repoKind === 'folder' && !options?.preserveExistingKind
  const reuse = async (existingRepo: Repo) => {
    const repo = relist(existingRepo)
    return {
      repo: reopen ? await reopenProjectAsFolder(store, repo) : repo,
      alreadyExisted: true
    }
  }
  const existing = store
    .getRepos()
    .find(
      (repo) =>
        isRepoOnCatalogHost(repo) && normalizeRuntimePathForComparison(repo.path) === pathKey
    )
  if (existing) {
    return reuse(existing)
  }

  const resolvedPathKey = normalizeRuntimePathForComparison(resolvedPath)
  if (resolvedPathKey !== pathKey) {
    const existingAfterRootResolve = store
      .getRepos()
      .find(
        (repo) =>
          isRepoOnCatalogHost(repo) &&
          normalizeRuntimePathForComparison(repo.path) === resolvedPathKey
      )
    if (existingAfterRootResolve) {
      return reuse(existingAfterRootResolve)
    }
  }
  const existingAtRealPath =
    admitted.savedThroughWsl(resolvedPath) ??
    (await findProjectAtSameRealPath(store.getRepos().filter(isRepoOnCatalogHost), resolvedPath))
  if (existingAtRealPath) {
    return reuse(existingAtRealPath)
  }

  const isMainCheckout = matchLinkedWorktreeMainCheckout(gitInfo)
  const trackedMainRepo = store
    .getRepos()
    .find((repo) => isRepoOnCatalogHost(repo) && isMainCheckout(repo))
  if (trackedMainRepo) {
    return reuse(trackedMainRepo)
  }

  // repos:add passes no keepFolderKind: the plugin file-open fallback registers folders through it without a choice.
  const [detected, keep] = await Promise.all([
    detectRepoLocalMetadata({
      repoPath: resolvedPath,
      kind: repoKind,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }),
    options?.keepFolderKind && repoKind === 'folder'
      ? hasGitMarker(resolvedPath, { followSymlink: true })
      : false
  ])
  // Another registration can finish while the awaits above are pending.
  const raceWinner = store.getRepos().find((repo) => {
    if (!isRepoOnCatalogHost(repo)) {
      return false
    }
    const repoPathKey = normalizeRuntimePathForComparison(repo.path)
    return repoPathKey === pathKey || repoPathKey === resolvedPathKey || isMainCheckout(repo)
  })
  if (raceWinner) {
    return reuse(raceWinner)
  }
  const repo: Repo = {
    ...createLocalProjectRecord({
      path: resolvedPath,
      displayName: displayName?.trim() || getRepoName(resolvedPath),
      kind: repoKind,
      detected
    }),
    ...(keep ? { keepFolderKind: true as const } : {}),
    ...(options?.hidden ? { hiddenAt: Date.now() } : {})
  }

  store.addRepo(repo)
  await prepareLocalWorktreeRootForRepo(store, repo)
  return { repo, alreadyExisted: false }
}
