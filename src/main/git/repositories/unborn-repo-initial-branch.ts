import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isShowRefNoMatchError } from '../../../shared/git/refs/git-show-ref-no-match'
import {
  REPO_CREATE_FAILURE_COPY,
  repoCreateFailure
} from '../../../shared/repository/creation/repo-create-failure-copy'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { runWithGitReadCacheInvalidation } from '../source-control/git-read-cache-invalidation'

const INITIAL_COMMIT_MESSAGE = 'Initial commit'

const ISOLATED_GIT_ENV_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_ASK_YESNO'
])

const inFlightInitialBranchByRepo = new Map<string, Promise<void>>()

export type UnbornGitRepoInfo = {
  branchName: string
}

/** Remove inherited repo-location overrides so cwd always selects the intended repository. */
function isolatedGitEnv(): { env?: NodeJS.ProcessEnv } {
  const inherited = Object.keys(process.env).filter((key) =>
    ISOLATED_GIT_ENV_KEYS.has(key.toUpperCase())
  )
  if (inherited.length === 0) {
    return {}
  }
  const env = { ...process.env }
  for (const key of inherited) {
    delete env[key]
  }
  return { env }
}

function buildGitOptions(repoPath: string, options: LocalGitExecOptions = {}) {
  const wslDistro = options.wslDistro ?? parseWslUncPath(repoPath)?.distro
  return {
    cwd: repoPath,
    ...(wslDistro ? { wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.canStart ? { canStart: options.canStart } : {}),
    ...isolatedGitEnv()
  }
}

async function runSerializedPerRepo<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = inFlightInitialBranchByRepo.get(key)
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous ? previous.then(() => current) : current
  inFlightInitialBranchByRepo.set(key, tail)
  if (previous) {
    await previous
  }
  try {
    return await task()
  } finally {
    release()
    if (inFlightInitialBranchByRepo.get(key) === tail) {
      inFlightInitialBranchByRepo.delete(key)
    }
  }
}

/** Returns the unborn branch name when the work tree has zero commits and no local or remote refs. */
export async function probeUnbornGitRepo(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<UnbornGitRepoInfo | null> {
  const gitOpts = buildGitOptions(repoPath, options)
  try {
    await gitExecFileAsync(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], gitOpts)
    return null
  } catch (error) {
    if (!isShowRefNoMatchError(error)) {
      return null
    }
  }

  try {
    const [{ stdout: insideWorkTree }, { stdout: headRef }, { stdout: anyRefs }] =
      await Promise.all([
        gitExecFileAsync(['rev-parse', '--is-inside-work-tree'], gitOpts),
        gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], gitOpts),
        gitExecFileAsync(['for-each-ref', '--count=1', 'refs/heads', 'refs/remotes'], gitOpts)
      ])
    if (insideWorkTree.trim() !== 'true' || anyRefs.trim().length > 0) {
      return null
    }
    const trimmedHead = headRef.trim()
    if (!trimmedHead.startsWith('refs/heads/')) {
      return null
    }
    const branchName = trimmedHead.slice('refs/heads/'.length)
    return branchName ? { branchName } : null
  } catch {
    return null
  }
}

/** Atomically creates a hook-free empty root commit on an unborn repo without touching staged or untracked files. */
export async function createInitialBranchCommit(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<{ created: boolean; branchName: string | null }> {
  const wslDistro = options.wslDistro ?? parseWslUncPath(repoPath)?.distro ?? ''
  const lockKey = `${wslDistro}\0${normalizeRuntimePathForComparison(repoPath)}`
  return runSerializedPerRepo(lockKey, async () => {
    const unborn = await probeUnbornGitRepo(repoPath, options)
    if (!unborn) {
      return { created: false, branchName: null }
    }
    const gitOpts = buildGitOptions(repoPath, options)
    try {
      return await runWithGitReadCacheInvalidation(async () => {
        // Plumbing avoids commit hooks and never reads or mutates the index or working tree.
        const { stdout: emptyTree } = await gitExecFileAsync(['mktree'], { ...gitOpts, stdin: '' })
        const { stdout: commitOid } = await gitExecFileAsync(
          ['commit-tree', emptyTree.trim(), '-m', INITIAL_COMMIT_MESSAGE],
          gitOpts
        )
        const refName = `refs/heads/${unborn.branchName}`
        try {
          // Empty oldvalue atomically requires the ref to not exist yet; core.hooksPath= disables reference-transaction hooks.
          await gitExecFileAsync(
            [
              '-c',
              'core.hooksPath=',
              'update-ref',
              '--create-reflog',
              '-m',
              `commit (initial): ${INITIAL_COMMIT_MESSAGE}`,
              refName,
              commitOid.trim(),
              ''
            ],
            gitOpts
          )
        } catch (updateError) {
          const branchExists = await gitExecFileAsync(
            ['rev-parse', '--verify', '--quiet', refName],
            gitOpts
          ).then(
            () => true,
            () => false
          )
          if (branchExists) {
            return { created: false, branchName: null }
          }
          throw updateError
        }
        return { created: true, branchName: unborn.branchName }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/Please tell me who you are|user\.name|user\.email/i.test(message)) {
        throw new Error(REPO_CREATE_FAILURE_COPY.gitIdentityMissing)
      }
      throw new Error(repoCreateFailure('initialCommitFailed', { detail: message }).error)
    }
  })
}
