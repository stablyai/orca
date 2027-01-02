import { randomUUID } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { getRepoName } from '../../git/repositories/repository-name'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { ensureDirectory, withoutStrayTrailingSpace } from '../../filesystem/ensure-directory'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { relistHiddenProject } from '../../persistence/tracking-repos/relist-hidden-project'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'
import { runtimeRepoIsRegistrationCandidate } from '../workspaces/catalog/runtime-worktree-selection'
import { refuseWindowsDriveProject } from './windows-drive-folder-exemption'
import {
  WslHostWindowsDriveRefusalError,
  type WslHostWindowsDriveRefusal
} from '#shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import type { RepoCreateFailure } from '#shared/repository/creation/repo-create-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { getDefaultCreateProjectParent } from './default-create-project-parent'
import { admitProjectFolder } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import {
  withoutDotSegments,
  withoutWin32Namespace
} from '../../filesystem/win32-namespaced-project-path'
import { hasGitMarker } from '../files/server-browse/browse-git-repo-marker'

type RuntimeRepositoryRegistrationDependencies = {
  getStore: () => RuntimeStore | null
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
}

export class RuntimeRepositoryRegistrationController {
  constructor(private readonly deps: RuntimeRepositoryRegistrationDependencies) {}

  async add(
    requestedPath: string,
    kind: 'git' | 'folder' = 'git',
    executionHostId?: ExecutionHostId | null,
    displayName?: string,
    options?: { preserveExistingKind?: boolean; allowWindowsDrive?: boolean; hidden?: boolean }
  ): Promise<{ repo: Repo; created: boolean }> {
    const store = this.requireStore()
    let path = withoutWin32Namespace(requestedPath)
    if (!isAbsolute(path)) {
      throw new Error('Project path must be an absolute path')
    }
    const admitted = await admitProjectFolder(store, path)
    if (admitted.saved) {
      return this.reuseExisting(store, admitted.saved, false, executionHostId, options?.hidden)
    }
    path = admitted.folder
    await refuseWindowsDriveProject(path, { kind, allowWindowsDrive: options?.allowWindowsDrive })
    if (kind === 'folder') {
      const { assertExistingLocalFolder } =
        await import('../../workspaces/catalog/existing-local-folder')
      await assertExistingLocalFolder(path, store)
    }
    if (kind === 'git') {
      await awaitWindowsHostGitEnvironmentReady({ cwd: path })
    }
    const gitInfo =
      kind === 'git'
        ? await (
            await import('../../git/repositories/discovery/repo-detection')
          ).inspectGitRepoForRegistrationAsync(path)
        : null
    if (gitInfo && !gitInfo.isRepo) {
      const { describeWslUncAccessDenied } =
        await import('../../wsl/filesystem/wsl-unc-access-denied')
      const { gitRepoAccessDenied } =
        await import('../../git/repositories/discovery/git-repo-access-denied')
      const refusal =
        gitInfo.ownershipError ?? (await describeWslUncAccessDenied(path, store.getSettings()))
      throw refusal
        ? new Error(refusal)
        : ((await gitRepoAccessDenied(path)) ?? new Error(`Not a valid git repository: ${path}`))
    }
    // Store Git's resolved toplevel; symlink aliases/subfolders hide the main checkout as external.
    const repoPath = await withoutDotSegments(gitInfo?.rootPath ?? path)
    const sameHostRepos = (): Repo[] =>
      store.getRepos().filter((repo) => runtimeRepoIsRegistrationCandidate(repo, executionHostId))
    // Resolved toplevel lets symlink aliases find existing registrations.
    const findAtPath = (): Repo | undefined =>
      sameHostRepos().find(
        (repo) => runtimePathsEqual(repo.path, path) || runtimePathsEqual(repo.path, repoPath)
      )
    const [{ findProjectAtSameRealPath }, { matchLinkedWorktreeMainCheckout }] = await Promise.all([
      import('../../workspaces/catalog/project-realpath-identity'),
      import('../../workspaces/catalog/linked-worktree-main-checkout')
    ])
    const isMainCheckout = matchLinkedWorktreeMainCheckout(gitInfo)
    const existing =
      findAtPath() ??
      admitted.savedThroughWsl(repoPath) ??
      (await findProjectAtSameRealPath(sameHostRepos(), repoPath)) ??
      sameHostRepos().find(isMainCheckout)
    const reopen = kind === 'folder' && !options?.preserveExistingKind
    if (existing) {
      return this.reuseExisting(store, existing, reopen, executionHostId, options?.hidden)
    }
    // This controller validated/read the path locally; runtime: is the paired-client address, not another machine.
    const { detectRepoLocalMetadata } = await import('../../repository-icons/repo-icon-autodetect')
    const [detected, keep] = await Promise.all([
      detectRepoLocalMetadata({ repoPath, kind, executionHostId: LOCAL_EXECUTION_HOST_ID }),
      kind === 'folder' ? hasGitMarker(repoPath, { followSymlink: true }) : false
    ])
    // A concurrent add of the same folder can finish while the awaits above are pending.
    const raceWinner = findAtPath() ?? sameHostRepos().find(isMainCheckout)
    if (raceWinner) {
      return this.reuseExisting(store, raceWinner, reopen, executionHostId, options?.hidden)
    }
    const repo: Repo = {
      id: randomUUID(),
      path: repoPath,
      displayName: displayName?.trim() || getRepoName(repoPath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...(executionHostId != null ? { executionHostId } : {}),
      ...detected,
      ...(keep ? { keepFolderKind: true as const } : {}),
      addedAt: Date.now(),
      kind,
      ...(options?.hidden ? { hiddenAt: Date.now() } : {}),
      ...(kind === 'git' ? { externalWorktreeVisibilityLegacy: false } : {})
    }
    store.addRepo(repo)
    const { prepareLocalWorktreeRootForRepo } =
      await import('../../workspaces/creation/worktree-root-preparation')
    await prepareLocalWorktreeRootForRepo(store, repo)
    this.invalidate(repo.id)
    return { repo: store.getRepo(repo.id) ?? repo, created: true }
  }

  private async reuseExisting(
    store: RuntimeStore,
    existing: Repo,
    reopen: boolean,
    executionHostId: ExecutionHostId | null | undefined,
    hidden: boolean | undefined
  ): Promise<{ repo: Repo; created: boolean }> {
    const previousKind = existing.kind
    const relisted = hidden ? null : relistHiddenProject(store, existing)
    let repo = relisted ?? existing
    if (reopen && !isFolderRepo(existing)) {
      const { reopenProjectAsFolder } =
        await import('../../workspaces/catalog/reopen-project-as-folder')
      repo = await reopenProjectAsFolder(store, repo)
    }
    const kindChanged = repo.kind !== previousKind
    if (kindChanged) {
      invalidateAuthorizedRootsCache()
    }
    const host = parseExecutionHostId(executionHostId)
    if (repo.executionHostId == null && host?.kind === 'runtime') {
      const adopted = store.updateRepo(repo, { executionHostId: host.id }) ?? {
        ...repo,
        executionHostId: host.id
      }
      this.invalidate(repo.id)
      return { repo: adopted, created: false }
    }
    if (kindChanged || relisted) {
      this.deps.notifyReposChanged()
    }
    return { repo, created: false }
  }

  async create(
    parentPath: string,
    name: string,
    kind: 'git' | 'folder' = 'git'
  ): Promise<
    { repo: Repo } | (RepoCreateFailure & { windowsDriveRefusal?: WslHostWindowsDriveRefusal })
  > {
    const store = this.requireStore()
    const { repoCreateFailure } =
      await import('#shared/repository/creation/repo-create-failure-copy')
    const trimmedName = name.trim()
    let trimmedParentPath = await withoutStrayTrailingSpace(
      withoutWin32Namespace(parentPath.trimStart())
    )
    const repoKind: 'git' | 'folder' = kind === 'folder' ? 'folder' : 'git'
    if (!trimmedName) {
      return repoCreateFailure('nameEmpty')
    }
    if (/[\\/]/.test(trimmedName) || trimmedName === '.' || trimmedName === '..') {
      return repoCreateFailure('nameInvalid')
    }
    if (!trimmedParentPath) {
      return repoCreateFailure('parentRequired')
    }
    if (!isAbsolute(trimmedParentPath)) {
      return repoCreateFailure('parentNotAbsolute')
    }
    try {
      await refuseWindowsDriveProject(trimmedParentPath)
      trimmedParentPath = (await admitProjectFolder(store, trimmedParentPath, trimmedName)).folder
    } catch (error) {
      // An optional field: older clients read only `error`.
      return error instanceof WslHostWindowsDriveRefusalError
        ? { error: error.message, windowsDriveRefusal: error.data }
        : { error: errorMessage(error) }
    }
    const { getClonePathComparisonKey, getSavedProjectPathKeys } =
      await import('../../git/repositories/cloning/repo-clone-path')
    const targetPath = join(trimmedParentPath, trimmedName)
    let targetPathKeys = await getSavedProjectPathKeys(targetPath)
    // Qualify by host: identical SSH paths name another machine's directory.
    const findLocalAtTarget = (kind?: 'git' | 'folder'): Repo | undefined =>
      store
        .getRepos()
        .find(
          (repo) =>
            (!kind || getRepoKind(repo) === kind) &&
            runtimeRepoIsRegistrationCandidate(repo) &&
            targetPathKeys.includes(getClonePathComparisonKey(repo.path))
        )
    const existing = findLocalAtTarget()
    if (existing) {
      return { repo: existing }
    }

    let createdDir = false
    try {
      await ensureDirectory(trimmedParentPath)
      const existingStat = await stat(targetPath).catch((error: unknown) => {
        if (isENOENT(error)) {
          return null
        }
        throw error
      })
      if (existingStat) {
        if (!existingStat.isDirectory()) {
          return repoCreateFailure('targetNotFolder', { name: trimmedName })
        }
        if ((await readdir(targetPath)).length > 0) {
          return repoCreateFailure('targetNotEmpty', { name: trimmedName })
        }
      } else {
        await mkdir(targetPath, { recursive: false })
        createdDir = true
      }
    } catch (error) {
      const message = errorMessage(error)
      return repoCreateFailure('prepareDirectoryFailed', { detail: message })
    }

    if (repoKind === 'git') {
      const { initializeCreatedGitRepo } = await import('./repository-git-init')
      const failure = await initializeCreatedGitRepo(targetPath, createdDir)
      if (failure) {
        return failure
      }
    }
    targetPathKeys = await getSavedProjectPathKeys(targetPath)
    const raceWinner = findLocalAtTarget()
    if (raceWinner) {
      return { repo: raceWinner }
    }
    const [
      { inspectGitRepoForRegistrationAsync },
      { detectRepoLocalMetadata },
      { prepareLocalWorktreeRootForRepo }
    ] = await Promise.all([
      import('../../git/repositories/discovery/repo-detection'),
      import('../../repository-icons/repo-icon-autodetect'),
      import('../../workspaces/creation/worktree-root-preparation')
    ])
    // Register Git's checkout path so the new project stays its own selected checkout.
    const repoPath =
      repoKind === 'git'
        ? (await inspectGitRepoForRegistrationAsync(targetPath)).rootPath
        : targetPath
    const detected = await detectRepoLocalMetadata({
      repoPath,
      kind: repoKind,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    // Another add of the same project can finish during detection.
    const lateWinner = findLocalAtTarget(repoKind)
    if (lateWinner) {
      return { repo: lateWinner }
    }
    const repo: Repo = {
      id: randomUUID(),
      path: repoPath,
      displayName: trimmedName,
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...detected,
      addedAt: Date.now(),
      kind: repoKind,
      ...(repoKind === 'git' ? { externalWorktreeVisibilityLegacy: false } : {})
    }
    store.addRepo(repo)
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    this.invalidate(repo.id)
    return { repo: store.getRepo(repo.id) ?? repo }
  }

  /** Root of the repository that `folderPath` is the root or a tracked folder of, by Add project's rule. */
  async findGitRepoRoot(folderPath: string): Promise<string | null> {
    const { findGitRepoRootOfTypedFolder } =
      await import('../../git/repositories/discovery/enclosing-git-repo')
    return findGitRepoRootOfTypedFolder(folderPath)
  }

  /** Read on this host so a paired client suggests this host's Workspace Directory, not its own. */
  defaultCreateParent(): string {
    return getDefaultCreateProjectParent(this.requireStore().getSettings())
  }

  private requireStore(): RuntimeStore {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return store
  }

  private invalidate(repoId: string): void {
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repoId)
    this.deps.notifyReposChanged()
  }
}
