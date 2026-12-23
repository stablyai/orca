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
import { normalizeRuntimePathForLocalPlatform } from '../../shared/file-access/cross-platform-path'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../shared/git/remotes/git-remote-identity'
import { awaitWindowsHostGitEnvironmentReady } from '../git/command-runner/host-routing/windows-host-git-environment'
import { getRepoName } from '../git/repositories/repository-name'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import { detectRepoLocalMetadata } from '../repository-icons/repo-icon-autodetect'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import { createNestedRepoImportTargetResolver } from './nested-repo-import-target'

const normalizeLocalPath = (value: string): string =>
  normalizeRuntimePathForLocalPlatform(value, process.platform)

const failEntry = (
  repoPath: string,
  errorCode: 'not_in_scan' | 'not_git_repository' | 'import_failed',
  error: string
): ProjectGroupImportResult['projects'][number] => ({
  path: repoPath,
  status: 'failed',
  errorCode,
  error
})

const summarizeImport = (
  projects: ProjectGroupImportResult['projects'],
  addedRepos: Repo[] = []
) => ({
  result: {
    projects,
    importedCount: projects.filter((entry) => entry.status === 'imported').length,
    alreadyKnownCount: projects.filter((entry) => entry.status === 'already-known').length,
    failedCount: projects.filter((entry) => entry.status === 'failed').length
  },
  addedRepos
})

async function readOriginIdentity(repoPath: string): Promise<GitRemoteIdentity | undefined> {
  const remoteUrl = (
    await runTaskFolderGit(repoPath, ['config', '--get', 'remote.origin.url']).catch(() => '')
  ).trim()
  const canonicalKey = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
  return canonicalKey ? { canonicalKey, remoteName: 'origin', remoteUrl } : undefined
}

function getLocalMemberInfo(
  member: ProjectMember,
  reposById: ReadonlyMap<string, Repo[]>
): { isLocal: boolean; paths: string[] } {
  const matchingRepos = member.repoId ? (reposById.get(member.repoId) ?? []) : []
  const localRepo = matchingRepos.find(
    (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  const isLocal = Boolean(
    localRepo ||
    (matchingRepos.length > 0
      ? member.sourceHostId === LOCAL_EXECUTION_HOST_ID
      : (member.sourceHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID)
  )
  if (!isLocal) {
    return { isLocal: false, paths: [] }
  }
  const paths: string[] = []
  if (localRepo?.path) {
    paths.push(normalizeLocalPath(localRepo.path))
  }
  if (
    member.sourcePath &&
    (!member.sourceHostId || member.sourceHostId === LOCAL_EXECUTION_HOST_ID)
  ) {
    paths.push(normalizeLocalPath(member.sourcePath))
  }
  return { isLocal: true, paths }
}

type ValidatedMember = {
  repoPath: string
  realPathKey?: string
  displayName: string
  existingRepoId?: string
  gitRemoteIdentity?: GitRemoteIdentity
}

function mergeProjectMembers(
  existingMembers: readonly ProjectMember[],
  anchorRepo: Repo,
  validatedMembers: readonly ValidatedMember[],
  repos: readonly Repo[]
): ProjectMember[] {
  const reposById = new Map<string, Repo[]>()
  for (const repo of repos) {
    reposById.set(repo.id, [...(reposById.get(repo.id) ?? []), repo])
  }
  const nextMembers: ProjectMember[] = [...existingMembers]
  if (!nextMembers.some((member) => member.repoId === anchorRepo.id)) {
    const anchorKey = normalizeLocalPath(anchorRepo.path)
    const idx = nextMembers.findIndex((member) =>
      getLocalMemberInfo(member, reposById).paths.includes(anchorKey)
    )
    if (idx !== -1) {
      if (!nextMembers[idx].repoId) {
        nextMembers[idx] = {
          ...nextMembers[idx],
          repoId: anchorRepo.id,
          ...(nextMembers[idx].sourcePath ? {} : { sourcePath: anchorRepo.path })
        }
      }
    } else {
      nextMembers.unshift({
        id: `member_${anchorRepo.id}`,
        displayName: anchorRepo.displayName,
        kind: isFolderRepo(anchorRepo) ? 'folder' : 'git',
        repoId: anchorRepo.id,
        sourcePath: anchorRepo.path
      })
    }
  }
  for (const entry of validatedMembers) {
    const memberKey = normalizeLocalPath(entry.repoPath)
    const matches = nextMembers.flatMap((member, index) => {
      const info = getLocalMemberInfo(member, reposById)
      if (!info.isLocal) {
        return []
      }
      const idMatch = Boolean(entry.existingRepoId && member.repoId === entry.existingRepoId)
      const pathMatch =
        info.paths.includes(memberKey) ||
        (entry.realPathKey !== undefined && info.paths.includes(entry.realPathKey))
      return idMatch || pathMatch ? [index] : []
    })
    if (matches.some((index) => nextMembers[index].kind === 'git')) {
      continue
    }
    if (matches.length > 0) {
      const matched = nextMembers[matches[0]]
      const attachRepoId =
        !matched.repoId &&
        entry.existingRepoId &&
        !nextMembers.some((member) => member.repoId === entry.existingRepoId)
      nextMembers[matches[0]] = {
        ...matched,
        kind: 'git',
        ...(attachRepoId ? { repoId: entry.existingRepoId } : {}),
        ...(matched.sourcePath ? {} : { sourcePath: entry.repoPath }),
        ...(matched.gitRemoteIdentity || !entry.gitRemoteIdentity
          ? {}
          : { gitRemoteIdentity: entry.gitRemoteIdentity })
      }
      continue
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
  return nextMembers
}

type NestedMultiRepoImportStore = Pick<Store, 'getRepos' | 'addRepo'> &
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
}): Promise<{
  result: ProjectGroupImportResult
  addedRepos: Repo[]
}> {
  const { store, parentPath, projectName, selectedPaths, rejectedPaths, connectionId } = args
  const results = rejectedPaths.map((repoPath) =>
    failEntry(repoPath, 'not_in_scan', 'Repository was not found in the nested repo scan result')
  )
  if (connectionId) {
    for (const repoPath of selectedPaths) {
      results.push(failEntry(repoPath, 'not_git_repository', 'Not a valid git repository'))
    }
    return summarizeImport(results)
  }

  const importTargetResolver = createNestedRepoImportTargetResolver()
  const validatedMembers: ValidatedMember[] = []
  const seenNormalized = new Set<string>()
  for (const repoPath of selectedPaths) {
    try {
      await awaitWindowsHostGitEnvironmentReady({ cwd: repoPath })
      const hasGitMarker = await lstat(path.join(repoPath, '.git'))
        .then(() => true)
        .catch(() => false)
      if (!hasGitMarker) {
        results.push(failEntry(repoPath, 'not_git_repository', 'Not a valid git repository'))
        continue
      }
      const resolvedPath = await importTargetResolver.resolveLocal(repoPath)
      const normalizedPath = normalizeLocalPath(resolvedPath)
      const realPathKey = await realpath(resolvedPath)
        .then(normalizeLocalPath)
        .catch(() => null)
      if (
        seenNormalized.has(normalizedPath) ||
        (realPathKey !== null && seenNormalized.has(realPathKey))
      ) {
        continue
      }
      seenNormalized.add(normalizedPath)
      if (realPathKey !== null) {
        seenNormalized.add(realPathKey)
      }
      const existingRepo = store
        .getRepos()
        .find(
          (candidate) =>
            getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
            (normalizeLocalPath(candidate.path) === normalizedPath ||
              (realPathKey !== null && normalizeLocalPath(candidate.path) === realPathKey))
        )
      const gitRemoteIdentity =
        existingRepo?.gitRemoteIdentity ?? (await readOriginIdentity(resolvedPath))
      validatedMembers.push({
        repoPath: resolvedPath,
        ...(realPathKey !== null ? { realPathKey } : {}),
        displayName: existingRepo?.displayName ?? getRepoName(resolvedPath),
        ...(existingRepo ? { existingRepoId: existingRepo.id } : {}),
        ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
      })
    } catch {
      results.push(failEntry(repoPath, 'import_failed', 'Repository could not be imported'))
    }
  }
  if (validatedMembers.length === 0) {
    return summarizeImport(results)
  }

  const normalizedParent = normalizeLocalPath(parentPath)
  const existingAnchor = store
    .getRepos()
    .find(
      (candidate) =>
        getRepoExecutionHostId(candidate) === LOCAL_EXECUTION_HOST_ID &&
        normalizeLocalPath(candidate.path) === normalizedParent
    )
  const addedRepos: Repo[] = []
  let anchorRepo = existingAnchor
  if (!anchorRepo) {
    const detected = await detectRepoLocalMetadata({
      repoPath: parentPath,
      kind: 'folder',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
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
    addedRepos.push(anchorRepo)
  }

  const setup = store.getProjectHostSetups?.().find((entry) => entry.repoId === anchorRepo.id)
  const project = setup
    ? store.getProjects?.().find((entry) => entry.id === setup.projectId)
    : undefined
  if (project) {
    store.updateProject?.(project.id, {
      ...(projectName.trim() ? { displayName: projectName.trim() } : {}),
      members: mergeProjectMembers(
        project.members ?? [],
        anchorRepo,
        validatedMembers,
        store.getRepos()
      )
    })
  }
  results.push({
    path: anchorRepo.path,
    projectId: anchorRepo.id,
    status: existingAnchor ? 'already-known' : 'imported'
  })
  return summarizeImport(results, addedRepos)
}
