import { isGitUsageExitError } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { detectSparseCheckout } from '../../worktrees/sparse-checkout/worktree-sparse-state'

const STAGING_COMMANDS = new Set(['add', 'rm'])

/**
 * Git leaves files outside a sparse checkout's folders alone unless it is told that they are meant: it refuses a named
 * path, and skips a tracked one under `.` without a word. The person sees these files as changes, so they are meant.
 */
export async function gitExecStaging(
  args: string[],
  options: Parameters<typeof gitExecFileAsync>[1]
): ReturnType<typeof gitExecFileAsync> {
  const commandIndex = args[0] === '-c' ? 2 : 0
  if (
    !STAGING_COMMANDS.has(args[commandIndex]) ||
    !(await detectSparseCheckout(options.cwd, options))
  ) {
    return gitExecFileAsync(args, options)
  }
  try {
    return await gitExecFileAsync(args.toSpliced(commandIndex + 1, 0, '--sparse'), options)
  } catch (error) {
    // Git before 2.34 does not know the flag.
    if (!isGitUsageExitError(error)) {
      throw error
    }
    return gitExecFileAsync(args, options)
  }
}
