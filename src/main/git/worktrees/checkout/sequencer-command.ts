import { join } from 'node:path'
import type { GitCommitAction } from '../../../../shared/git/commands/git-commit-action'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import {
  keepCommentLines,
  readKeepMessageConfig
} from '../../source-control/mutations/prepared-commit-message'
import { resolveGitDir } from '../../source-control/resolve-git-dir'

/** Runs `git cherry-pick|revert --abort|--continue`; a continued pick keeps the "#" lines of its message. */
export async function runSequencerCommand(
  operation: GitCommitAction,
  action: 'abort' | 'continue',
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<void> {
  if (action === 'abort') {
    await gitExecFileAsync([operation, '--abort'], execution)
    return
  }
  const keepsMessage =
    operation === 'cherry-pick' &&
    (await keepCommentLines(join(await resolveGitDir(execution.cwd, execution), 'MERGE_MSG')))
  // Without -e, Git passes its own --cleanup, which outranks the config.
  const command = keepsMessage
    ? [...(await readKeepMessageConfig(execution)), operation, '--continue', '-e']
    : [operation, '--continue']
  await gitExecFileAsync(command, { ...execution, env: { ...process.env, GIT_EDITOR: 'true' } })
}
