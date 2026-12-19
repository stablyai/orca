import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isShowRefNoMatchError } from '../../../shared/git/refs/git-show-ref-no-match'
import {
  REPO_CREATE_FAILURE_COPY,
  repoCreateFailure
} from '../../../shared/repository/creation/repo-create-failure-copy'
import { gitEnvWithoutYesNoPrompt } from '../command-runner/git-environment/git-no-prompt-env'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { runWithGitReadCacheInvalidation } from '../source-control/git-read-cache-invalidation'

const INITIAL_COMMIT_MESSAGE = 'Initial commit'

export type UnbornGitRepoInfo = {
  branchName: string
}

function buildGitOptions(repoPath: string, options: LocalGitExecOptions = {}) {
  const wslDistro = options.wslDistro ?? parseWslUncPath(repoPath)?.distro
  return {
    cwd: repoPath,
    ...(wslDistro ? { wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.canStart ? { canStart: options.canStart } : {})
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

/** Creates an empty root commit on an unborn repository without committing staged or untracked files. */
export async function createInitialBranchCommit(
  repoPath: string,
  options: LocalGitExecOptions = {}
): Promise<{ created: boolean; branchName: string | null }> {
  const unborn = await probeUnbornGitRepo(repoPath, options)
  if (!unborn) {
    return { created: false, branchName: null }
  }
  const gitOpts = buildGitOptions(repoPath, options)
  try {
    await runWithGitReadCacheInvalidation(() =>
      // --only with --allow-empty creates an empty root commit while leaving any staged files untouched.
      gitExecFileAsync(['commit', '--allow-empty', '--only', '-m', INITIAL_COMMIT_MESSAGE], {
        ...gitOpts,
        ...gitEnvWithoutYesNoPrompt()
      })
    )
    return { created: true, branchName: unborn.branchName }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/Please tell me who you are|user\.name|user\.email/i.test(message)) {
      throw new Error(REPO_CREATE_FAILURE_COPY.gitIdentityMissing)
    }
    throw new Error(repoCreateFailure('initialCommitFailed', { detail: message }).error)
  }
}
