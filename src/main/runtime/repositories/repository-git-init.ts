import { rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  repoCreateFailure,
  type RepoCreateFailure
} from '../../../shared/repository/creation/repo-create-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

export async function initializeCreatedGitRepo(
  targetPath: string,
  createdDir: boolean
): Promise<RepoCreateFailure | null> {
  let step: 'init' | 'commit' = 'init'
  let madeRepo = false
  try {
    // Host Git on purpose: the new repo has no project yet, even inside one.
    const { stdout } = await gitExecFileAsync(['init'], { cwd: targetPath, hostGit: true })
    // Git prints "Reinitialized existing" for a repository that Windows' view of a WSL folder missed.
    madeRepo = /^Initialized /m.test(stdout)
    step = 'commit'
    await gitExecFileAsync(['commit', '--allow-empty', '-m', 'Initial commit'], {
      cwd: targetPath,
      // Host Git on purpose: the new repo has no project yet, even inside one.
      hostGit: true
    })
    return null
  } catch (error) {
    if (madeRepo) {
      await rm(join(targetPath, '.git'), { recursive: true, force: true }).catch(() => {})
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
