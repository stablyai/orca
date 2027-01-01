import { snapshotLocalBranchMetadata } from '../../refs/snapshot/branch-ref-snapshot'
import type { RuntimeGitLocalBranches } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { BranchSwitchCreation } from '#shared/git/branch-switch-target'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  pendingWslDriveCheckoutGitRouting,
  runsMinimalStat
} from '../../command-runner/host-routing/wsl-drive-checkout-git-routing'
import { gitEnvWithoutYesNoPrompt } from '../../command-runner/git-environment/git-no-prompt-env'
import { translateWorktreePath } from '../catalog/worktree-path-comparison'
import { parseCheckoutSkippedPaths } from './checkout-skipped-paths'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'

/** Reject empty and option-like names here too: relay callers can bypass RPC schema validation. */
function assertValidBranchName(branch: string): void {
  if (branch.length === 0 || branch.startsWith('-')) {
    throw new Error('invalid_branch_name')
  }
}

/** Leave conflicting changes to Git; trailing -- disambiguates the branch from pathspecs. */
export async function checkoutBranch(
  worktreePath: string,
  branch: string,
  options: GitRuntimeOptions & { detached?: boolean; leaveSubmodules?: boolean } = {},
  creation?: BranchSwitchCreation
): Promise<{ skippedPaths: string[] }> {
  assertValidBranchName(branch)
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  // Status never lists ignored files.
  const switchArgs = ['checkout', '--no-overwrite-ignore']
  if (creation?.kind !== 'new') {
    await pendingWslDriveCheckoutGitRouting(switchArgs, gitOptions)
    // A full check re-reads a whole WSL drive checkout; status already rechecks watched edits there.
    if (!runsMinimalStat(switchArgs, worktreePath, options)) {
      switchArgs.unshift('-c', 'core.checkStat=default', '-c', 'core.trustctime=true')
    }
    if (options.leaveSubmodules) {
      switchArgs.unshift('-c', 'submodule.recurse=false')
    }
  }
  const args =
    creation?.kind === 'new'
      ? ['checkout', '--no-track', '-b', branch, '--']
      : [...switchArgs, ...(options.detached ? ['--detach', `${branch}^{commit}`] : [branch]), '--']
  const run = (argv: string[]) =>
    // A locked file must fail the checkout, not open a prompt while the switch lock is held.
    gitExecFileAsync(argv, { ...gitOptions, ...gitEnvWithoutYesNoPrompt() })
  const { stderr } = await runWithGitReadCacheInvalidation(() =>
    creation?.kind === 'remote'
      ? withNewTrackingBranch(run, branch, creation.startPoint, () => run(args))
      : run(args)
  )
  return { skippedPaths: parseCheckoutSkippedPaths(stderr) }
}

/** `checkout --track -b` writes the files first, so a branch or a config file that Git cannot write
 *  leaves the other branch's files staged on the current one. Here the files come last. */
async function withNewTrackingBranch<T>(
  run: (argv: string[]) => Promise<unknown>,
  branch: string,
  startPoint: string,
  checkout: () => Promise<T>
): Promise<T> {
  await run(['branch', '--no-track', branch, startPoint])
  try {
    await run(['branch', `--set-upstream-to=${startPoint}`, branch])
    return await checkout()
  } catch (error) {
    // Git keeps the branch when the checkout landed after all, such as with a failing hook.
    await run(['branch', '-D', branch]).catch(() => {})
    throw error
  }
}

/** Current checkout state stays request-specific while the shared branch population is reused. */
export async function listLocalBranches(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<RuntimeGitLocalBranches> {
  options.signal?.throwIfAborted()
  const {
    refs,
    current,
    worktreePaths: occupied
  } = await snapshotLocalBranchMetadata(worktreePath, options)
  options.signal?.throwIfAborted()
  const branches = refs.map((ref) => ref.label)
  if (current) {
    const index = branches.indexOf(current)
    if (index !== -1) {
      branches.splice(index, 1)
    }
    branches.unshift(current)
  }
  const committedAt: Record<string, number> = Object.create(null)
  const worktreePaths: Record<string, string> = Object.create(null)
  for (const ref of refs) {
    committedAt[ref.label] = ref.committedAt
  }
  for (const [name, path] of occupied) {
    worktreePaths[name] = translateWorktreePath(path, worktreePath, options)
  }
  return { current, branches, committedAt, worktreePaths }
}
