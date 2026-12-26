import { lstat, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  repoCreateFailure,
  type RepoCreateFailure
} from '../../../shared/repository/creation/repo-create-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

export async function initializeCreatedGitRepo(
  targetPath: string,
  createdDir: boolean
): Promise<RepoCreateFailure | null> {
  let step: 'init' | 'commit' = 'init'
  let madeRepo = false
  const gitPath = join(targetPath, '.git')
  try {
    const hadGit = await lstat(gitPath).then(
      () => true,
      (error: unknown) => !isFileMissing(error)
    )
    // Host Git on purpose: the new repo has no project yet, even inside one.
    const { stdout } = await gitExecFileAsync(['init'], { cwd: targetPath, hostGit: true })
    // Git prints "Reinitialized existing" for a repository that Windows' view of a WSL folder missed.
    madeRepo = !hadGit && /^Initialized /m.test(stdout)
    step = 'commit'
    await gitExecFileAsync(['commit', '--allow-empty', '-m', 'Initial commit'], {
      cwd: targetPath,
      // Host Git on purpose: the new repo has no project yet, even inside one.
      hostGit: true
    })
    return null
  } catch (error) {
    if (madeRepo && (await holdsNoCommittedWork(targetPath))) {
      await rm(gitPath, { recursive: true, force: true }).catch(() => {})
    }
    if (createdDir) {
      // Never recursive: mkdir's success doesn't prove what the folder holds now.
      await rmdir(targetPath).catch(() => {})
    }
    const message = errorMessage(error)
    if (step === 'commit' && /Please tell me who you are|user\.name|user\.email/i.test(message)) {
      return repoCreateFailure('gitIdentityMissing')
    }
    return repoCreateFailure(step === 'init' ? 'gitInitFailed' : 'initialCommitFailed', {
      detail: message
    })
  }
}

/** Git also prints "Initialized" for a damaged `.git` without HEAD, so ask it what the repository holds. */
async function holdsNoCommittedWork(repoPath: string): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectsize)'],
      { cwd: repoPath, hostGit: true }
    )
    // A first commit that failed can leave only the empty tree.
    return stdout.split('\n').every((line) => line.trim() === '' || line.trim() === 'tree 0')
  } catch {
    return false
  }
}
