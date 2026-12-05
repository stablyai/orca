import { chmod, copyFile, lstat, open, realpath, rename, stat, unlink } from 'node:fs/promises'
import {
  GUEST_ROOTED_PATH,
  resolveGitMetadataPath
} from '../../../shared/git/metadata/git-metadata-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isWindowsAbsolutePathLike } from '../../../shared/file-access/cross-platform-path'
import {
  commitIdentityPairMatches,
  isGitConfigNoMatch,
  readGitCommitIdentity,
  readGitCommitIdentityFile,
  validateGitCommitIdentity,
  type GitCommitIdentityInput,
  type GitCommitIdentityRunner,
  type RepoCommitIdentityValues,
  type SetRepoCommitIdentityResult
} from '../../../shared/git/identity/repo-commit-identity'
import {
  GIT_LOCK_CONTENTION_RETRY_DELAYS_MS,
  retryOnGitLockContention
} from '../../../shared/git/commands/git-lock-contention'
import { resolveWslGuestPath } from '../../wsl/filesystem/wsl-guest-drive-path'
import { usesHostGitForWslLinkedWorktree } from '../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { GitCommitIdentityError } from '../../../shared/git/identity/git-commit-identity-error'

// This lock spans two Git commands, which can take longer on busy or cross-OS hosts.
const CONFIG_LOCK_RETRY_DELAYS_MS = [...GIT_LOCK_CONTENTION_RETRY_DELAYS_MS, 800, 1500, 2500]

class StaleCommitIdentityError extends Error {}

function isFileMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function acquireConfigLock(lockPath: string): Promise<void> {
  await retryOnGitLockContention(async () => {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      await handle.close()
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      ) {
        throw new Error('could not lock config file for project identity: File exists', {
          cause: error
        })
      }
      throw error
    }
  }, CONFIG_LOCK_RETRY_DELAYS_MS)
}

async function updateStagedValue(
  runGit: GitCommitIdentityRunner,
  stagedGitPath: string,
  key: 'user.name' | 'user.email',
  value: string | null
): Promise<void> {
  if (value !== null) {
    await retryOnGitLockContention(() =>
      runGit(['config', '--file', stagedGitPath, '--replace-all', key, value])
    )
    return
  }
  try {
    await retryOnGitLockContention(() =>
      runGit(['config', '--file', stagedGitPath, '--unset-all', key])
    )
  } catch (error) {
    if (!isGitConfigNoMatch(error, 5)) {
      throw error
    }
  }
}

export async function writeGitCommitIdentity(
  runGit: GitCommitIdentityRunner,
  repoPath: string,
  wslDistro: string | undefined,
  identity: GitCommitIdentityInput,
  beforeCommit?: () => void,
  expected?: RepoCommitIdentityValues
): Promise<SetRepoCommitIdentityResult> {
  validateGitCommitIdentity(identity)
  const { stdout } = await runGit(['rev-parse', '--git-path', 'config'])
  const gitConfigPath = stdout.replace(/\r?\n$/, '')
  const executionWslDistro = wslDistro ?? parseWslUncPath(repoPath)?.distro
  const configEntryPath = resolveGitMetadataPath(repoPath, gitConfigPath, {
    wslDistro: executionWslDistro
  })
  let hostConfigPath = configEntryPath
  if (!hostConfigPath || gitConfigPath.includes('\0')) {
    throw new GitCommitIdentityError(
      'git_commit_identity_config_path',
      'Git could not resolve the shared repository config path.'
    )
  }
  let configIsSymlink = false
  try {
    configIsSymlink = (await lstat(hostConfigPath)).isSymbolicLink()
    if (configIsSymlink) {
      hostConfigPath = await realpath(hostConfigPath)
    }
  } catch (error) {
    if (!isFileMissing(error) || configIsSymlink) {
      throw error
    }
  }
  const gitUsesWsl = Boolean(
    executionWslDistro &&
    (GUEST_ROOTED_PATH.test(gitConfigPath) ||
      parseWslUncPath(repoPath) ||
      (!isWindowsAbsolutePathLike(gitConfigPath) &&
        !usesHostGitForWslLinkedWorktree(repoPath, executionWslDistro)))
  )
  const hostLockPath = `${hostConfigPath}.lock`
  const gitLockPath = configIsSymlink
    ? `${gitUsesWsl ? await resolveWslGuestPath(executionWslDistro!, hostConfigPath) : hostConfigPath}.lock`
    : `${gitConfigPath}.lock`
  await acquireConfigLock(hostLockPath)
  try {
    try {
      await copyFile(hostConfigPath, hostLockPath)
      if (process.platform !== 'win32') {
        const original = await stat(hostConfigPath)
        await chmod(hostLockPath, original.mode)
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        throw error
      }
    }
    if (expected) {
      const stagedLocal = await readGitCommitIdentityFile(runGit, gitLockPath)
      if (!commitIdentityPairMatches(expected, stagedLocal)) {
        throw new StaleCommitIdentityError('Git commit identity changed since it was read.')
      }
    }
    await updateStagedValue(runGit, gitLockPath, 'user.name', identity?.name ?? null)
    await updateStagedValue(runGit, gitLockPath, 'user.email', identity?.email ?? null)
    if (configIsSymlink && (await realpath(configEntryPath!)) !== hostConfigPath) {
      throw new GitCommitIdentityError(
        'git_commit_identity_config_link_changed',
        'The repository config link changed while Git identity was being saved.'
      )
    }
    beforeCommit?.()
    await rename(hostLockPath, hostConfigPath)
  } catch (error) {
    try {
      await unlink(hostLockPath)
    } catch (cleanupError) {
      if (!isFileMissing(cleanupError)) {
        throw new AggregateError(
          [error, cleanupError],
          'Git identity was not saved and its staged config lock could not be removed.'
        )
      }
    }
    if (error instanceof StaleCommitIdentityError) {
      return { status: 'conflict' }
    }
    throw error
  }
  // The acknowledged pair is what this transaction wrote, not a post-rename read a terminal could have raced.
  const local: RepoCommitIdentityValues = identity
    ? { name: identity.name, email: identity.email }
    : { name: null, email: null }
  const { effective } = await readGitCommitIdentity(runGit)
  return { status: 'saved', identity: { local, effective } }
}
