import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { removeWorktree } from '../removal/worktree-removal'
import {
  type AddWorktreeOptions,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  worktreeAddTimeoutMessage
} from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'

function switchLocalBranchArgs(branch: string): string[] {
  if (branch !== '@') {
    return ['switch', '--no-guess', '--', branch]
  }
  // switch reads @ as HEAD. A temporary local upstream selects the branch without bypassing Git's busy check.
  return [
    '-c',
    'branch..orca-existing.remote=.',
    '-c',
    'branch..orca-existing.merge=refs/heads/@',
    'switch',
    '--no-guess',
    '--',
    '.orca-existing@{upstream}'
  ]
}

export async function addLocalBranchWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  options: AddWorktreeOptions
): Promise<void> {
  if (!options.pathProvenAbsent) {
    throw new Error(`The checkout path "${worktreePath}" is already in use.`)
  }
  // Even with --no-guess-remote, worktree add <path> <name> can create a tracking branch.
  await runWorktreeAddWithMissingRegistrationRecovery({
    repoPath,
    worktreePath,
    branch,
    addArgs: [
      'worktree',
      'add',
      '--detach',
      '--no-checkout',
      '--end-of-options',
      worktreePath,
      `refs/heads/${branch}`
    ],
    checkoutWorkersArgs: [],
    noCheckout: true,
    options
  })
  let pendingSwitches = 0
  try {
    await gitExecFileAsync(
      [...(await checkoutWorkersGitArgs(repoPath, options)), ...switchLocalBranchArgs(branch)],
      {
        ...gitExecOptions(worktreePath, options),
        admissionClass: 'checkout',
        terminationBarrier: true,
        observeTreeTermination: (verified) => {
          pendingSwitches++
          void verified.then(() => {
            pendingSwitches--
          })
        },
        timeout: options.timeout ?? resolveWorktreeAddTimeoutMs()
      }
    )
    // A post-checkout hook can switch branches before Git returns.
    const head = await gitExecFileAsync(
      ['symbolic-ref', '--quiet', 'HEAD'],
      gitExecOptions(worktreePath, options)
    )
    if (head.stdout.trim() !== `refs/heads/${branch}`) {
      throw new Error(`The checkout at "${worktreePath}" left the requested branch "${branch}".`)
    }
  } catch (error) {
    if (error instanceof GitCommandTimeoutError) {
      error.message = worktreeAddTimeoutMessage(error.timeoutMs)
    }
    // On Windows a stop may confirm only the root exit. A hook still running must keep its checkout.
    if (pendingSwitches > 0) {
      throw error
    }
    // Only remove our new checkout. A failing hook can already have committed on this branch.
    await removeWorktree(repoPath, worktreePath, true, {
      wslDistro: options.wslDistro,
      deleteBranch: false
    }).catch(() => undefined)
    throw error
  }
}
