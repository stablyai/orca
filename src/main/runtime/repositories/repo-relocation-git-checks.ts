import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readWorktreeLinks } from '../../git/worktrees/removal/worktree-prune-guard'
import { probeGitRemoteIdentity } from '../../workspaces/catalog/repo-git-remote-identity'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'

export async function isSameOrSymlinkRoot(inputPath: string, rootPath: string): Promise<boolean> {
  if (runtimePathsEqual(inputPath, rootPath)) {
    return true
  }
  try {
    const [realInput, realRoot] = await Promise.all([realpath(inputPath), realpath(rootPath)])
    return runtimePathsEqual(realInput, realRoot)
  } catch {
    return false
  }
}

async function readRootCommits(repoPath: string): Promise<Set<string> | null> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-list', '--max-parents=0', 'HEAD'], {
      cwd: repoPath,
      timeout: 5000
    })
    const commits = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    return commits.length > 0 ? new Set(commits) : null
  } catch {
    return null
  }
}

export async function assertSameGitRepository(
  repo: Repo,
  newPath: string,
  force: boolean
): Promise<{ gitRemoteIdentity?: Repo['gitRemoteIdentity'] } | undefined> {
  const shouldUpdateRemote = force || !repo.gitRemoteIdentity
  const expectedRemote = repo.gitRemoteIdentity?.canonicalKey
  const probe =
    expectedRemote || shouldUpdateRemote
      ? await probeGitRemoteIdentity(newPath, LOCAL_EXECUTION_HOST_ID)
      : null

  if (!force) {
    if (expectedRemote && probe) {
      if (probe.status === 'resolved' && probe.identity.canonicalKey !== expectedRemote) {
        throw new Error(
          `Target repository remote (${probe.identity.canonicalKey}) does not match the current project (${expectedRemote}). Pass --force to relocate anyway.`
        )
      }
      if (probe.status === 'no-remote') {
        throw new Error(
          `Target repository has no remote matching ${expectedRemote}. Pass --force to relocate anyway.`
        )
      }
    }
    const [oldRoots, newRoots] = await Promise.all([
      readRootCommits(repo.path),
      readRootCommits(newPath)
    ])
    if (oldRoots && newRoots) {
      const sharesRoot = [...oldRoots].some((hash) => newRoots.has(hash))
      if (!sharesRoot) {
        throw new Error(
          'Target repository does not share a root commit with the current project. Pass --force to relocate anyway.'
        )
      }
    }
  }

  if (!shouldUpdateRemote || !probe) {
    return undefined
  }
  return {
    gitRemoteIdentity: probe.status === 'resolved' ? probe.identity : undefined
  }
}

export function collectRelocatedWorktreeIds(
  store: RuntimeStore,
  repo: Repo,
  oldPath: string,
  newPath: string
): Map<string, string> {
  const worktreeIds = new Map<string, string>()
  worktreeIds.set(composeWorktreeId(repo.id, oldPath), composeWorktreeId(repo.id, newPath))

  for (const worktreeId of Object.keys(store.getAllWorktreeMeta())) {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (!parsed || parsed.repoId !== repo.id) {
      continue
    }
    if (runtimePathsEqual(parsed.worktreePath, oldPath)) {
      worktreeIds.set(worktreeId, composeWorktreeId(repo.id, newPath))
      continue
    }
    const rebased = rebasePathInsideRoot(parsed.worktreePath, oldPath, newPath)
    if (rebased) {
      worktreeIds.set(worktreeId, composeWorktreeId(repo.id, rebased))
    }
  }
  return worktreeIds
}

export async function repairLinkedWorktrees(
  store: RuntimeStore,
  repoId: string,
  oldMainPath: string,
  newMainPath: string
): Promise<void> {
  const candidatePaths: string[] = []
  const addCandidate = async (dir: string): Promise<void> => {
    if (
      runtimePathsEqual(dir, newMainPath) ||
      candidatePaths.some((existing) => runtimePathsEqual(existing, dir)) ||
      !(await stat(dir).then(
        (entry) => entry.isDirectory(),
        () => false
      ))
    ) {
      return
    }
    candidatePaths.push(dir)
  }

  for (const worktreeId of Object.keys(store.getAllWorktreeMeta())) {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (parsed && parsed.repoId === repoId) {
      await addCandidate(parsed.worktreePath)
    }
  }

  for (const { link } of await readWorktreeLinks(join(newMainPath, '.git', 'worktrees'))) {
    const wtDir = link.replace(/[\\/]\.git$/, '')
    if (wtDir) {
      await addCandidate(rebasePathInsideRoot(wtDir, oldMainPath, newMainPath) ?? wtDir)
    }
  }

  if (candidatePaths.length === 0) {
    return
  }
  try {
    await gitExecFileAsync(['worktree', 'repair', '--', ...candidatePaths], {
      cwd: newMainPath,
      timeout: 10_000
    })
  } catch (error) {
    console.warn('[runtime] git worktree repair after repo relocate failed:', error)
  }
}
