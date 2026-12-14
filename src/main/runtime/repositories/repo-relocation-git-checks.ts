import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readAllWorktreeMetaForRepo } from '../../persistence/host-qualified-worktree-meta'
import { rebaseIfInside } from '../../persistence/tracking-repos/repo-relocation-session-paths'
import { probeGitRemoteIdentity } from '../../workspaces/catalog/repo-git-remote-identity'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { runtimePathsEqual } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { RelocationRoots } from './repo-relocation-worktrees'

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
    const shallow = await gitExecFileAsync(['rev-parse', '--is-shallow-repository'], {
      cwd: repoPath,
      timeout: 5000
    })
    if (shallow.stdout.trim() !== 'false') {
      return null
    }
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

async function readHead(cwd: string): Promise<string | undefined> {
  try {
    return (
      await gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], { cwd, timeout: 5000 })
    ).stdout.trim()
  } catch {
    return undefined
  }
}

class RepositoryIdentityMismatch extends Error {
  readonly code = 'repo_identity_mismatch'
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
        throw new RepositoryIdentityMismatch(
          `Target repository remote (${probe.identity.canonicalKey}) does not match the current project (${expectedRemote}). Pass --force to relocate anyway.`
        )
      }
      if (probe.status === 'no-remote') {
        throw new RepositoryIdentityMismatch(
          `Target repository has no remote matching ${expectedRemote}. Pass --force to relocate anyway.`
        )
      }
    }
    // Git otherwise walks up to an unrelated parent checkout after a move.
    const hasOldCheckout = await stat(join(repo.path, '.git')).then(
      () => true,
      () => false
    )
    const [oldRoots, newRoots] = await Promise.all([
      hasOldCheckout ? readRootCommits(repo.path) : null,
      readRootCommits(newPath)
    ])
    if (oldRoots && newRoots) {
      const sharesRoot = [...oldRoots].some((hash) => newRoots.has(hash))
      if (!sharesRoot) {
        throw new RepositoryIdentityMismatch(
          'Target repository does not share a root commit with the current project. Pass --force to relocate anyway.'
        )
      }
    } else if (
      !(expectedRemote && probe?.status === 'resolved') &&
      !(await isSameOrSymlinkRoot(repo.path, newPath))
    ) {
      const [oldHead, newHead] = await Promise.all([
        hasOldCheckout ? readHead(repo.path) : undefined,
        readHead(newPath)
      ])
      if (!oldHead || oldHead !== newHead) {
        throw new RepositoryIdentityMismatch(
          'Cannot verify repository identity. Check the target repository and pass --force to relocate anyway.'
        )
      }
    }
  }

  if (!shouldUpdateRemote || !probe || probe.status === 'unavailable') {
    return undefined
  }
  return {
    gitRemoteIdentity: probe.status === 'resolved' ? probe.identity : undefined
  }
}

export function collectRelocatedWorktreeIds(
  store: RuntimeStore,
  repo: Repo,
  newPath: string,
  { physicalRoot, moved }: RelocationRoots
): Map<string, string> {
  const worktreeIds = new Map<string, string>()
  const destinations = new Map<string, string>()
  const add = (from: string, to: string): void => {
    if (runtimePathsEqual(from, to)) {
      return
    }
    const destination = composeWorktreeId(repo.id, to)
    worktreeIds.set(composeWorktreeId(repo.id, from), destination)
    destinations.set(normalizeRuntimePathForComparison(from), destination)
  }
  // Git can own the physical workspace even when only the alias appears in the catalog.
  add(physicalRoot, newPath)
  add(repo.path, newPath)
  for (const [from, to] of moved) {
    add(from, to)
    if (physicalRoot !== repo.path) {
      add(rebaseIfInside(to, newPath, physicalRoot), to)
      add(rebaseIfInside(to, newPath, repo.path), to)
    }
  }
  for (const worktreeId of Object.keys(readAllWorktreeMetaForRepo(store, repo))) {
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (parsed?.repoId === repo.id) {
      const destination = destinations.get(normalizeRuntimePathForComparison(parsed.worktreePath))
      if (destination && destination !== worktreeId) {
        worktreeIds.set(worktreeId, destination)
      }
    }
  }
  return worktreeIds
}
