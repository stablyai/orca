import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { stripCredentialsFromMessage } from '#shared/git/remotes/git-remote-error'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import {
  gitExecOptions,
  worktreeAddTimeoutMessage,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

// A WSL login shell adds `logout`.
const NOT_HOOK_OUTPUT =
  /^(?:Preparing worktree |Updating files:|Filtering content:|Switched to a new branch |Already on |logout$)/

function checkoutHookWarning(error: unknown): string {
  const lastLines = (readGitCommandFailureStderr(error) ?? '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line && !NOT_HOOK_OUTPUT.test(line))
    .slice(-5)
  const reason =
    error instanceof GitCommandTimeoutError
      ? `a Git hook was still running. ${worktreeAddTimeoutMessage(error.timeoutMs)}`
      : 'a Git hook failed.'
  const output = stripCredentialsFromMessage(lastLines.join('\n')).slice(-500)
  return [`The files were checked out, but ${reason}`, output].filter(Boolean).join(' ')
}

/** Runs Git. When the files are checked out and only its hook failed, resolves to a warning once that hook has ended. */
export async function runGitKeepingFailedHook(
  isCheckedOut: (error: unknown) => boolean | Promise<boolean>,
  args: string[],
  options: GitExecOptions
): Promise<string | undefined> {
  let terminated: Promise<void> | undefined
  try {
    await gitExecFileAsync(args, {
      ...options,
      observeChildTermination: (ended, writes) => {
        terminated = ended
        options.observeChildTermination?.(ended, writes)
      }
    })
    return undefined
  } catch (error) {
    if (options.signal?.aborted || options.canStart?.() === false) {
      throw error
    }
    // A timeout is reported before the hook it stopped has exited.
    await terminated
    if (await isCheckedOut(error)) {
      return checkoutHookWarning(error)
    }
    throw error
  }
}

/** `git worktree add`'s hook call, for a checkout Orca wrote itself. */
export function runCheckoutHook(
  worktreePath: string,
  head: string,
  options: GitWorktreeExecOptions
): Promise<string | undefined> {
  // Git passes a null old commit for a brand-new checkout.
  const nullOid = '0'.repeat(head.length)
  return runGitKeepingFailedHook(
    () => true,
    ['hook', 'run', '--ignore-missing', 'post-checkout', '--', nullOid, head, '1'],
    gitExecOptions(worktreePath, options)
  )
}

/** Git prints the branch line once the files are written, just before the hook. */
export const printedCheckedOutBranch = (error: unknown): boolean =>
  /^(?:Already on|Switched to a new branch) '/m.test(readGitCommandFailureStderr(error) ?? '')
