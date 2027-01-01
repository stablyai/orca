import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { getErrorCode } from '../worktree-operation-options'
import { withCheckoutLock } from './branch-switch'

export async function runOnShownHead<T>(
  worktreePath: string,
  shownHead: string | undefined,
  options: GitRuntimeOptions,
  run: () => Promise<T>
): Promise<T> {
  if (shownHead === undefined) {
    return run()
  }
  return withCheckoutLock(worktreePath, async () => {
    const exec = gitOptionsForWorktree(worktreePath, options)
    const { stdout } = await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], exec).catch(
      (error: unknown) => {
        if (getErrorCode(error) !== '1') {
          throw error
        }
        return gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], exec)
      }
    )
    if (stdout.replace(/\r?\n$/, '') !== shownHead) {
      throw new HostCopyError('branchChanged')
    }
    // Terminal Git ignores Orca's lock and can still switch between this check and the write.
    return run()
  })
}
