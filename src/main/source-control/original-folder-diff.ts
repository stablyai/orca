import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { GitDiffResult } from '../../shared/git/diff/git-diff-compare-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../git/command-runner/git-runtime-options'
import { gitReportedPath } from '../git/source-control/git-pathspec'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { hasGitMarker } from '../runtime/files/server-browse/browse-git-repo-marker'

export type FolderDiffCatalog = Pick<
  RuntimeStore,
  'getProjectHostSetups' | 'getProjects' | 'getRepoForHost'
>

type DiffPaths = { worktreePath: string; filePath: string; oldPath?: string }

/** Original folder tabs use project-relative paths. Only a configured Git member can supply an index. */
async function resolveOriginalFolderDiff(
  store: FolderDiffCatalog | undefined,
  repo: Repo | undefined,
  paths: DiffPaths
): Promise<DiffPaths> {
  if (!store || !repo || !isFolderRepo(repo) || !isRepoOnCatalogHost(repo)) {
    return paths
  }
  const root = resolve(paths.worktreePath)
  if (relative(root, repo.path) !== '') {
    return paths
  }
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && entry.hostId === LOCAL_EXECUTION_HOST_ID)
  const project = setup && store.getProjects?.().find((p) => p.id === setup.projectId)
  if (!project?.members?.some((member) => member.kind === 'git')) {
    return paths
  }
  const realRoot = await realpath(root)
  const file = resolve(realRoot, paths.filePath)
  let owner: string | undefined
  for (const member of project.members) {
    if (member.kind !== 'git') {
      continue
    }
    const source = member.repoId
      ? store.getRepoForHost?.(member.repoId, LOCAL_EXECUTION_HOST_ID)?.path
      : member.sourceHostId === LOCAL_EXECUTION_HOST_ID
        ? member.sourcePath
        : undefined
    if (!source || !isAbsolute(source)) {
      continue
    }
    // A symlinked project can record members under either spelling of its root.
    const sourcePath = resolve(source)
    const candidate = isDescendantOrEqualExact(sourcePath, root)
      ? resolve(realRoot, relative(root, sourcePath))
      : sourcePath
    if (
      relative(realRoot, candidate) !== '' &&
      relative(candidate, file) !== '' &&
      isDescendantOrEqualExact(candidate, owner ?? realRoot) &&
      isDescendantOrEqualExact(file, candidate)
    ) {
      owner = candidate
    }
  }
  if (!owner) {
    return paths
  }

  const oldFile = paths.oldPath && resolve(realRoot, paths.oldPath)
  if (oldFile && (oldFile === owner || !isDescendantOrEqualExact(oldFile, owner))) {
    throw new Error('The previous file path is outside the member repository')
  }
  // A stale member path must not follow a replacement link or borrow an ancestor's Git index.
  const realOwner = await realpath(owner)
  if (relative(owner, realOwner) !== '' || !(await hasGitMarker(realOwner))) {
    throw new Error('The project member is no longer a Git checkout inside this folder')
  }
  return {
    worktreePath: realOwner,
    filePath: relative(owner, file),
    ...(oldFile ? { oldPath: relative(owner, oldFile) } : {})
  }
}

export async function readFolderAwareDiff(
  store: FolderDiffCatalog | undefined,
  repo: Repo | undefined,
  request: DiffPaths & { staged: boolean; gitOptions: GitRuntimeOptions },
  read: (paths: DiffPaths) => Promise<GitDiffResult>
): Promise<GitDiffResult> {
  const paths = await resolveOriginalFolderDiff(store, repo, request)
  const result = await read(paths)
  if (
    paths.worktreePath === request.worktreePath ||
    !request.staged ||
    paths.oldPath ||
    result.originalContent ||
    !result.modifiedContent
  ) {
    return result
  }

  // The CLI cannot get rename sources from the non-Git parent. Only probe apparent staged additions.
  const { worktreePath, filePath } = paths
  const renames = await gitExecFileAsync(
    [
      'diff',
      '--cached',
      '--name-status',
      '-z',
      '--diff-filter=R',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv'
    ],
    gitReadOptionsForWorktree(worktreePath, request.gitOptions)
  ).catch(() => null)
  const fields = renames?.stdout.split('\0') ?? []
  const target = gitReportedPath(filePath, worktreePath, request.gitOptions)
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === target) {
      return read({ ...paths, oldPath: fields[i + 1] })
    }
  }
  return result
}
