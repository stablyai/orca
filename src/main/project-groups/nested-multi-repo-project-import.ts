import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectMember } from '#shared/project/project-types'
import type { ProjectGroupImportResult } from '#shared/project/groups/project-group-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '#shared/git/remotes/git-remote-identity'
import { awaitWindowsHostGitEnvironmentReady } from '../git/command-runner/host-routing/windows-host-git-environment'
import { getRepoName } from '../git/repositories/repository-name'
import { getRepoKind, isFolderRepo } from '#shared/repository/repo-kind'
import { detectRepoLocalMetadata } from '../repository-icons/repo-icon-autodetect'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import { keepProjectRow } from '../persistence/tracking-repos/project-add-claims'
import { relistHiddenProject } from '../persistence/tracking-repos/relist-hidden-project'
import type { ProjectFolderAdmission } from '../wsl/host-lifecycle/wsl-offline-project-admission'
import { createNestedRepoImportTargetResolver } from './nested-repo-import-target'

async function readOriginIdentity(repoPath: string): Promise<GitRemoteIdentity | undefined> {
  const remoteUrl = (
    await runTaskFolderGit(repoPath, ['config', '--get', 'remote.origin.url']).catch(() => '')
  ).trim()
  const canonicalKey = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
  return canonicalKey ? { canonicalKey, remoteName: 'origin', remoteUrl } : undefined
}

type NestedMultiRepoImportStore = Pick<Store, 'getRepos' | 'addRepo' | 'updateRepo'> &
  Partial<Pick<Store, 'getProjectHostSetups' | 'getProjects' | 'updateProject'>>

/**
 * Imports a parent folder containing nested Git repositories as a single plain-folder-rooted
 * Multi-Repo Project, attaching each selected child Git repository as a Project member.
 */
export async function importNestedAsMultiRepoProject(args: {
  store: NestedMultiRepoImportStore
  parentPath: string
  projectName: string
  selectedPaths: readonly string[]
  rejectedPaths: readonly string[]
  connectionId?: string
  /** See ProjectFolderAdmission. */
  savedThroughWsl?: ProjectFolderAdmission['savedThroughWsl']
}): Promise<{
  result: ProjectGroupImportResult
  addedRepos: Repo[]
}> {
  const { store, parentPath, projectName, selectedPaths, rejectedPaths, connectionId } = args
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
    existingRepo?: Repo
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
      const existingRepo =
        store
          .getRepos()
          .find(
            (candidate) =>
              getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
              (normalizeRuntimePathForComparison(candidate.path) === normalizedPath ||
                (realPathKey !== null &&
                  normalizeRuntimePathForComparison(candidate.path) === realPathKey))
          ) ?? args.savedThroughWsl?.(resolvedPath)
      const gitRemoteIdentity =
        existingRepo?.gitRemoteIdentity ?? (await readOriginIdentity(resolvedPath))
      validatedMembers.push({
        repoPath: resolvedPath,
        displayName: existingRepo?.displayName ?? getRepoName(resolvedPath),
        ...(existingRepo ? { existingRepo } : {}),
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

  const normalizedParent = normalizeRuntimePathForComparison(parentPath)
  const findAnchor = (kind?: 'folder'): Repo | undefined =>
    store
      .getRepos()
      .find(
        (candidate) =>
          (!kind || getRepoKind(candidate) === kind) &&
          getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
          normalizeRuntimePathForComparison(candidate.path) === normalizedParent
      ) ?? args.savedThroughWsl?.(parentPath, kind)
  const knownAnchor = findAnchor()
  const detected = knownAnchor
    ? null
    : await detectRepoLocalMetadata({
        repoPath: parentPath,
        kind: 'folder',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
  // Another add of the same project can finish during detection.
  const foundAnchor = knownAnchor ?? findAnchor('folder')
  const existingAnchor = foundAnchor && keepProjectRow(store, foundAnchor)
  if (existingAnchor) {
    relistHiddenProject(store, existingAnchor)
  }
  const addedRepos: Repo[] = []
  let anchorRepo = existingAnchor
  if (!anchorRepo) {
    anchorRepo = {
      id: randomUUID(),
      path: parentPath,
      displayName: projectName.trim() || getRepoName(parentPath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...detected,
      addedAt: Date.now(),
      kind: 'folder',
      externalWorktreeVisibilityLegacy: false,
      projectHostSetupMethod: 'imported-existing-folder'
    }
    store.addRepo(anchorRepo)
    keepProjectRow(store, anchorRepo)
    addedRepos.push(anchorRepo)
  }

  const setup = store.getProjectHostSetups?.().find((entry) => entry.repoId === anchorRepo.id)
  const project = setup
    ? store.getProjects?.().find((entry) => entry.id === setup.projectId)
    : undefined
  if (project) {
    const existingMembers = project.members ?? []
    const existingPaths = new Set(
      existingMembers
        .map((member) => member.sourcePath)
        .filter((value): value is string => Boolean(value))
        .map(normalizeRuntimePathForComparison)
    )
    const nextMembers: ProjectMember[] = [...existingMembers]
    if (!nextMembers.some((member) => member.repoId === anchorRepo.id)) {
      nextMembers.unshift({
        id: `member_${anchorRepo.id}`,
        displayName: anchorRepo.displayName,
        kind: isFolderRepo(anchorRepo) ? 'folder' : 'git',
        repoId: anchorRepo.id,
        sourcePath: anchorRepo.path
      })
    }
    for (const entry of validatedMembers) {
      const normalizedMember = normalizeRuntimePathForComparison(entry.repoPath)
      if (
        existingPaths.has(normalizedMember) ||
        (entry.existingRepo &&
          nextMembers.some((member) => member.repoId === entry.existingRepo?.id))
      ) {
        continue
      }
      const saved = entry.existingRepo && keepProjectRow(store, entry.existingRepo)
      existingPaths.add(normalizedMember)
      nextMembers.push({
        id: saved ? `member_${saved.id}` : `member_${randomUUID()}`,
        displayName: entry.displayName,
        kind: 'git',
        ...(saved
          ? { repoId: saved.id, sourcePath: entry.repoPath }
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
