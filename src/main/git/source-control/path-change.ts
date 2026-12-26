import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { gitReportedPath, literalPathspec } from './git-pathspec'
import { findContainingSubmodule, listSubmodulePaths } from './submodules/submodule-paths'
import { readTrackedLetterCase } from './tracked-letter-case'

/** Whether Git lists a change at this path or under it, or may hold one in a submodule. */
export async function hasGitChangeAtPath(
  repoRoot: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const gitPath = gitReportedPath(filePath, repoRoot, options).replace(/\/+$/, '')
  // The parent's status never names a file inside a submodule.
  if (findContainingSubmodule(await listSubmodulePaths(repoRoot, options), gitPath)) {
    return true
  }
  const trackedPath = (await readTrackedLetterCase(repoRoot, filePath, options)) ?? filePath
  const { stdout } = await gitExecFileAsync(
    [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=all',
      '--',
      literalPathspec(trackedPath, repoRoot, options)
    ],
    gitReadOptionsForWorktree(repoRoot, options)
  )
  return stdout !== ''
}
