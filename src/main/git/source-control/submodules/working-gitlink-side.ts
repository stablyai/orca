import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitBlobReadResult } from '../diffs/git-blob-read'
import { literalPathspec } from '../git-pathspec'
import { readGitlinkOidFromIndex, subprojectCommitText } from './submodule-gitlink-oid'

const ABSENT: GitBlobReadResult = { content: '', isBinary: false, exists: false }

/**
 * A gitlink's working-tree side as `git diff` reports it: the submodule's HEAD, the index pointer when
 * nothing is checked out there, or a deletion. Git is asked because a directory without its own
 * repository resolves `HEAD` to the superproject's.
 */
export async function readWorkingGitlinkSide(
  worktreePath: string,
  submodulePath: string,
  options: GitRuntimeOptions
): Promise<GitBlobReadResult> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'diff',
        '--submodule=short',
        '--ignore-submodules=none',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--',
        literalPathspec(submodulePath, worktreePath, options)
      ],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    const lines = stdout.split('\n')
    const added = lines.find((line) => line.startsWith('+Subproject commit '))
    if (added) {
      return { content: `${added.slice(1)}\n`, isBinary: false, exists: true }
    }
    if (lines.some((line) => line.startsWith('-Subproject commit '))) {
      return ABSENT
    }
    // No change against the index, so nothing checked out there still shows the index pointer.
    const indexOid = await readGitlinkOidFromIndex(worktreePath, submodulePath, options)
    return indexOid
      ? { content: subprojectCommitText(indexOid), isBinary: false, exists: true }
      : ABSENT
  } catch {
    return { content: '', isBinary: false, exists: true, failed: true }
  }
}
