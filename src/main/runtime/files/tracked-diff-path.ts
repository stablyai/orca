import { findTaskFolderGitMemberForPath } from '../../../shared/project/task-folder/task-folder-git-member-path'
import { readTrackedLetterCase } from '../../git/source-control/tracked-letter-case'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute
} from '../integrations/git/runtime-git-command-target'
import { readRuntimeGitUnlessWslStopped } from '../integrations/git/runtime-wsl-background-read-gate'
import type { RuntimeFileCommandHost } from './file-command-host'

/** `relativePath` as the index spells it, or unchanged where Git cannot tell. */
export async function readTrackedDiffPath(
  host: Pick<RuntimeFileCommandHost, 'resolveRuntimeGitTarget'>,
  worktreeSelector: string,
  filePath: string,
  relativePath: string
): Promise<string> {
  try {
    const target = await host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    const member = findTaskFolderGitMemberForPath(target.worktree.taskFolderMembers, filePath)
    const gitPath = member?.relativePath ?? relativePath
    const trackedPath = await readRuntimeGitUnlessWslStopped(target, () =>
      readTrackedLetterCase(
        member?.checkoutPath ?? target.worktree.path,
        gitPath,
        localGitOptionsForTarget(target)
      )
    )
    return trackedPath === null
      ? relativePath
      : relativePath.slice(0, -gitPath.length) + trackedPath
  } catch {
    // The diff tab still opens and reports its own Git failure.
    return relativePath
  }
}
