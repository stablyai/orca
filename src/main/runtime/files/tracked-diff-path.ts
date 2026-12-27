import { findTaskFolderGitMemberForPath } from '../../../shared/project/task-folder/task-folder-git-member-path'
import type { GitRuntimeOptions } from '../../git/command-runner/git-runtime-options'
import { hasGitChangeAtPath } from '../../git/source-control/path-change'
import { readTrackedLetterCase } from '../../git/source-control/tracked-letter-case'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute
} from '../integrations/git/runtime-git-command-target'
import { readRuntimeGitUnlessWslStopped } from '../integrations/git/runtime-wsl-background-read-gate'
import type { RuntimeFileCommandHost } from './file-command-host'

type DiffPathHost = Pick<RuntimeFileCommandHost, 'resolveRuntimeGitTarget'>

/** Reads Git where it holds `filePath`: the task folder member's checkout, else the worktree. */
async function readGitForDiffPath<T>(
  host: DiffPathHost,
  worktreeSelector: string,
  filePath: string,
  relativePath: string,
  read: (repoRoot: string, gitPath: string, options: GitRuntimeOptions) => Promise<T>
): Promise<T> {
  const target = await host.resolveRuntimeGitTarget(worktreeSelector)
  requireLocalRuntimeGitRoute(target)
  const member = findTaskFolderGitMemberForPath(target.worktree.taskFolderMembers, filePath)
  return readRuntimeGitUnlessWslStopped(target, () =>
    read(
      member?.checkoutPath ?? target.worktree.path,
      member?.relativePath ?? relativePath,
      localGitOptionsForTarget(target)
    )
  )
}

/** `relativePath` as the index spells it, or unchanged where Git cannot tell. */
export async function readTrackedDiffPath(
  host: DiffPathHost,
  worktreeSelector: string,
  filePath: string,
  relativePath: string
): Promise<string> {
  try {
    return await readGitForDiffPath(
      host,
      worktreeSelector,
      filePath,
      relativePath,
      async (repoRoot, gitPath, options) => {
        const trackedPath = await readTrackedLetterCase(repoRoot, gitPath, options)
        return trackedPath === null
          ? relativePath
          : relativePath.slice(0, -gitPath.length) + trackedPath
      }
    )
  } catch {
    // The diff tab still opens and reports its own Git failure.
    return relativePath
  }
}

/** False only when Git answers that nothing changed there, as for a mistyped path. */
export async function hasDiffAtPath(
  host: DiffPathHost,
  worktreeSelector: string,
  filePath: string,
  relativePath: string
): Promise<boolean> {
  try {
    return await readGitForDiffPath(
      host,
      worktreeSelector,
      filePath,
      relativePath,
      hasGitChangeAtPath
    )
  } catch {
    // The diff tab still opens and reports its own Git failure.
    return true
  }
}
