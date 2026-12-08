import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type { Repo } from '../../shared/repository/repo-types'
import type { ProjectMember } from '../../shared/project/project-types'
import type { ProjectGroupImportResult } from '../../shared/project/groups/project-group-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { DEFAULT_REPO_BADGE_COLOR } from '../../shared/repository/appearance/repo-badge-color'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../shared/git/remotes/git-remote-identity'
import { awaitWindowsHostGitEnvironmentReady } from '../git/command-runner/host-routing/windows-host-git-environment'
import { inspectGitRepoForRegistrationAsync } from '../git/repositories/discovery/repo-detection'
import { getRepoName } from '../git/repositories/repository-name'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { detectRepoLocalMetadata } from '../repository-icons/repo-icon-autodetect'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import { createNestedRepoImportTargetResolver } from './nested-repo-import-target'

async function readOriginIdentity(repoPath: string): Promise<GitRemoteIdentity | undefined> {
  const remoteUrl = (
    await runTaskFolderGit(repoPath, ['config', '--get', 'remote.origin.url']).catch(() => '')
  ).trim()
  const canonicalKey = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
  return canonicalKey ? { canonicalKey, remoteName: 'origin', remoteUrl } : undefined
}

type NestedMultiRepoImportStore = Pick<Store, 'getRepos' | 'addRepo'> &
  Partial<Pick<Store, 'getProjectHostSetups' | 'getProjects' | 'updateProject'>>

/**
 * Imports a parent folder or Git repo containing nested Git repositories as a single
 * Multi-Repo Project, attaching each selected child Git repository as a Project member.
 */
export async function importNestedAsMultiRepoProject(args: {
  store: NestedMultiRepoImportStore
  parentPath: string
  projectName: string
  selectedPaths: readonly string[]
  rejectedPaths: readonly string[]
  connectionId?: string
  rootKind?: 'git' | 'folder'
}): Promise<{
  result: ProjectGroupImportResult
  addedRepos: Repo[]
}> {
  const {
    store,
    parentPath,
    projectName,
    selectedPaths,
    rejectedPaths,
    connectionId,
    rootKind = 'folder'
  } = args
  const results: ProjectGroupImportResult['projects'] = rejectedPaths.map((repoPath) => ({
    path: repoPath,
    status: 'failed',
    errorCode: 'not_in_scan',
    error: 'Repository was not found in the nested repo scan result'
  }))
  if (connectionId) {
    for (const repoPath of selectedPaths) {
      results.push({
        path: repoPath,
        status: 'failed',
        errorCode: 'not_git_repository',
        error: 'Not a valid git repository'
      })
    }
    return {
      result: {
        projects: results,
        importedCount: 0,
        alreadyKnownCount: 0,
        failedCount: results.length
      },
      addedRepos: []
    }
  }

  const importTargetResolver = createNestedRepoImportTargetResolver()
  const validatedMembers: {
    repoPath: string
    displayName: string
    existingRepoId?: string
    gitRemoteIdentity?: GitRemoteIdentity
  }[] = []
  const seenNormalized = new Set<string>()

  for (const repoPath of selectedPaths) {
    try {
      await awaitWindowsHostGitEnvironmentReady({ cwd: repoPath })
      const hasGitMarker = await lstat(path.join(repoPath, '.git'))
        .then(() => true)
        .catch(() => false)
      if (!hasGitMarker) {
        results.push({
          path: repoPath,
          status: 'failed',
          errorCode: 'not_git_repository',
          error: 'Not a valid git repository'
        })
        continue
      }
      const resolvedPath = await importTargetResolver.resolveLocal(repoPath)
      const normalizedPath = normalizeRuntimePathForComparison(resolvedPath)
      if (seenNormalized.has(normalizedPath)) {
        continue
      }
      seenNormalized.add(normalizedPath)
      const realPathKey = await realpath(resolvedPath)
        .then(normalizeRuntimePathForComparison)
        .catch(() => null)
      const existingRepo = store
        .getRepos()
        .find(
          (candidate) =>
            getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
            (normalizeRuntimePathForComparison(candidate.path) === normalizedPath ||
              (realPathKey !== null &&
                normalizeRuntimePathForComparison(candidate.path) === realPathKey))
        )
      const gitRemoteIdentity =
        existingRepo?.gitRemoteIdentity ?? (await readOriginIdentity(resolvedPath))
      validatedMembers.push({
        repoPath: resolvedPath,
        displayName: existingRepo?.displayName ?? getRepoName(resolvedPath),
        ...(existingRepo ? { existingRepoId: existingRepo.id } : {}),
        ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
      })
    } catch {
      results.push({
        path: repoPath,
        status: 'failed',
        errorCode: 'import_failed',
        error: 'Repository could not be imported'
      })
    }
  }

  if (validatedMembers.length === 0) {
    return {
      result: {
        projects: results,
        importedCount: 0,
        alreadyKnownCount: 0,
        failedCount: results.filter((entry) => entry.status === 'failed').length
      },
      addedRepos: []
    }
  }

  let anchorKind: 'git' | 'folder' = 'folder'
  let anchorPath = parentPath
  if (rootKind === 'git') {
    await awaitWindowsHostGitEnvironmentReady({ cwd: parentPath })
    const gitInfo = await inspectGitRepoForRegistrationAsync(parentPath)
    if (gitInfo.isRepo) {
      const normalizedParent = normalizeRuntimePathForComparison(parentPath)
      const normalizedGitRoot = normalizeRuntimePathForComparison(gitInfo.rootPath)
      let matchesParent = normalizedGitRoot === normalizedParent
      if (!matchesParent) {
        const [parentReal, gitRootReal] = await Promise.all([
          realpath(parentPath)
            .then(normalizeRuntimePathForComparison)
            .catch(() => null),
          realpath(gitInfo.rootPath)
            .then(normalizeRuntimePathForComparison)
            .catch(() => null)
        ])
        matchesParent =
          (parentReal !== null &&
            (parentReal === normalizedGitRoot ||
              (gitRootReal !== null && parentReal === gitRootReal))) ||
          (gitRootReal !== null && gitRootReal === normalizedParent)
      }
      if (matchesParent) {
        anchorKind = 'git'
        anchorPath = await importTargetResolver.resolveLocal(gitInfo.rootPath)
      }
    }
  }

  const normalizedAnchorPath = normalizeRuntimePathForComparison(anchorPath)
  const anchorRealPathKey = await realpath(anchorPath)
    .then(normalizeRuntimePathForComparison)
    .catch(() => null)
  const existingAnchor = store
    .getRepos()
    .find(
      (candidate) =>
        getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
        (normalizeRuntimePathForComparison(candidate.path) === normalizedAnchorPath ||
          (anchorRealPathKey !== null &&
            normalizeRuntimePathForComparison(candidate.path) === anchorRealPathKey))
    )
  const addedRepos: Repo[] = []
  let anchorRepo = existingAnchor
  if (!anchorRepo) {
    const anchorRemoteIdentity =
      anchorKind === 'git' ? await readOriginIdentity(anchorPath) : undefined
    const detected = await detectRepoLocalMetadata({
      repoPath: anchorPath,
      kind: anchorKind,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    anchorRepo = {
      id: randomUUID(),
      path: anchorPath,
      displayName: projectName.trim() || getRepoName(anchorPath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...detected,
      ...(anchorRemoteIdentity ? { gitRemoteIdentity: anchorRemoteIdentity } : {}),
      addedAt: Date.now(),
      kind: anchorKind,
      externalWorktreeVisibilityLegacy: false,
      projectHostSetupMethod: 'imported-existing-folder'
    }
    store.addRepo(anchorRepo)
    addedRepos.push(anchorRepo)
  }

  const setup = store.getProjectHostSetups?.().find((entry) => entry.repoId === anchorRepo.id)
  const project = setup
    ? store.getProjects?.().find((entry) => entry.id === setup.projectId)
    : undefined
  if (project) {
    const existingMembers = project.members ?? []
    const existingRepoIds = new Set(
      existingMembers
        .map((member) => member.repoId)
        .filter((value): value is string => Boolean(value))
    )
    const existingPaths = new Set(
      existingMembers
        .map((member) => member.sourcePath)
        .filter((value): value is string => Boolean(value))
        .map(normalizeRuntimePathForComparison)
    )
    existingPaths.add(normalizeRuntimePathForComparison(anchorRepo.path))
    if (anchorRealPathKey !== null) {
      existingPaths.add(anchorRealPathKey)
    }
    const nextMembers: ProjectMember[] = [...existingMembers]
    if (!existingRepoIds.has(anchorRepo.id)) {
      existingRepoIds.add(anchorRepo.id)
      nextMembers.unshift({
        id: `member_${anchorRepo.id}`,
        displayName: anchorRepo.displayName,
        kind: isFolderRepo(anchorRepo) ? 'folder' : 'git',
        repoId: anchorRepo.id,
        sourcePath: anchorRepo.path,
        ...(anchorRepo.gitRemoteIdentity ? { gitRemoteIdentity: anchorRepo.gitRemoteIdentity } : {})
      })
    }
    for (const entry of validatedMembers) {
      const normalizedMember = normalizeRuntimePathForComparison(entry.repoPath)
      if (
        existingPaths.has(normalizedMember) ||
        (entry.existingRepoId && existingRepoIds.has(entry.existingRepoId))
      ) {
        continue
      }
      existingPaths.add(normalizedMember)
      if (entry.existingRepoId) {
        existingRepoIds.add(entry.existingRepoId)
      }
      nextMembers.push({
        id: entry.existingRepoId ? `member_${entry.existingRepoId}` : `member_${randomUUID()}`,
        displayName: entry.displayName,
        kind: 'git',
        ...(entry.existingRepoId
          ? { repoId: entry.existingRepoId, sourcePath: entry.repoPath }
          : { sourcePath: entry.repoPath, sourceHostId: LOCAL_EXECUTION_HOST_ID }),
        ...(entry.gitRemoteIdentity ? { gitRemoteIdentity: entry.gitRemoteIdentity } : {})
      })
    }
    store.updateProject?.(project.id, {
      ...(projectName.trim() ? { displayName: projectName.trim() } : {}),
      members: nextMembers
    })
  }

  results.push({
    path: anchorRepo.path,
    projectId: anchorRepo.id,
    status: existingAnchor ? 'already-known' : 'imported'
  })
  const importedCount = results.filter((entry) => entry.status === 'imported').length
  const alreadyKnownCount = results.filter((entry) => entry.status === 'already-known').length
  const failedCount = results.filter((entry) => entry.status === 'failed').length

  return {
    result: {
      projects: results,
      importedCount,
      alreadyKnownCount,
      failedCount
    },
    addedRepos
  }
}
