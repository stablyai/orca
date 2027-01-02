import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

/**
 * Git leaves paths outside a sparse checkout's folders alone unless it is told that they are meant. The person picked
 * them, so say so. Said only after that refusal, because Git before 2.34 does not know the flag.
 */
export async function gitExecIndexWrite(
  args: string[],
  options: Parameters<typeof gitExecFileAsync>[1]
): ReturnType<typeof gitExecFileAsync> {
  try {
    return await gitExecFileAsync(args, options)
  } catch (error) {
    const stderr = readGitCommandFailureStderr(error) ?? ''
    if (!stderr.includes('outside of your sparse-checkout definition')) {
      throw error
    }
    const [command, ...rest] = args
    return gitExecFileAsync([command, '--sparse', ...rest], options)
  }
}
