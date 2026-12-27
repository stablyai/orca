import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { removeWorktree } from '../removal/worktree-removal'
import { type AddWorktreeOptions, gitExecOptions } from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'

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
  try {
    await gitExecFileAsync(
      [...(await checkoutWorkersGitArgs(repoPath, options)), 'switch', '--no-guess', '--', branch],
      {
        ...gitExecOptions(worktreePath, options),
        admissionClass: 'checkout'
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
    // Only remove our new checkout. A failing hook can already have committed on this branch.
    await removeWorktree(repoPath, worktreePath, true, {
      wslDistro: options.wslDistro,
      deleteBranch: false
    }).catch(() => undefined)
    throw error
  }
}
