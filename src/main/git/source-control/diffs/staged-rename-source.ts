import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'

// A pathspec for the destination alone would hide the deletion Git needs to recognize a rename.
export async function readStagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  const renames = await gitExecFileAsync(
    [
      'diff',
      '--cached',
      '--relative',
      '--name-status',
      '-z',
      '--diff-filter=R',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv'
    ],
    { ...gitReadOptionsForWorktree(worktreePath, options), env }
  )
  const fields = renames.stdout.split('\0')
  const target = gitReportedPath(filePath, worktreePath, options)
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === target) {
      return fields[i + 1]
    }
  }
  return undefined
}
