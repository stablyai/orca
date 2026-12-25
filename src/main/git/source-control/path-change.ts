import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { literalPathspec } from './git-pathspec'

/** Whether Git lists a staged, unstaged or untracked change at this path or under it. */
export async function hasGitChangeAtPath(
  repoRoot: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=all',
      '--',
      literalPathspec(filePath, repoRoot, options)
    ],
    gitReadOptionsForWorktree(repoRoot, options)
  )
  return stdout !== ''
}
