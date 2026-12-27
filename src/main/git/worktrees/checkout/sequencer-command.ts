import { join } from 'node:path'
import type { GitCommitAction } from '../../../../shared/git/commands/git-commit-action'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { pathExists } from '../../source-control/mutations/git-conflict-operation'
import { keepCommentLines } from '../../source-control/mutations/prepared-commit-message'
import { resolveGitDir } from '../../source-control/resolve-git-dir'

/** Runs `git cherry-pick|revert --abort|--continue` without dropping comment lines from a picked message. */
export async function runSequencerCommand(
  operation: GitCommitAction,
  action: 'abort' | 'continue',
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<void> {
  if (action === 'abort') {
    await gitExecFileAsync([operation, '--abort'], execution)
    return
  }
  const editorless = { ...execution, env: { ...process.env, GIT_EDITOR: 'true' } }
  if (operation === 'cherry-pick') {
    const gitDir = await resolveGitDir(execution.cwd, execution)
    // Without CHERRY_PICK_HEAD, MERGE_MSG is a leftover and not the message of a stopped step.
    const restore =
      (await pathExists(join(gitDir, 'CHERRY_PICK_HEAD'))) &&
      (await keepCommentLines(join(gitDir, 'MERGE_MSG')))
    if (restore) {
      // The commit `--continue` makes for the stopped step, which always passes --cleanup=strip.
      try {
        await gitExecFileAsync(['commit', '--no-edit', '--cleanup=verbatim'], editorless)
      } catch (error) {
        await restore()
        throw error
      }
      if (!(await pathExists(join(gitDir, 'sequencer')))) {
        return
      }
    }
  }
  await gitExecFileAsync([operation, '--continue'], editorless)
}
