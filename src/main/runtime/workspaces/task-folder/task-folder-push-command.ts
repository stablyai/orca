import { pushHookFailureSummary } from '../../../../shared/git/remotes/git-push-hook-failure'
import { normalizeGitErrorMessage } from '../../../../shared/git/remotes/git-remote-error'
import { runTaskFolderGit } from './task-folder-git'

/** Runs `git push`; when the pre-push hook stops it, the error carries the hook's own output. */
export async function runTaskFolderPush(checkoutPath: string, args: string[]): Promise<void> {
  try {
    await runTaskFolderGit(checkoutPath, ['push', ...args])
  } catch (error) {
    const message = normalizeGitErrorMessage(error, 'push')
    throw pushHookFailureSummary(message) ? new Error(message) : error
  }
}
