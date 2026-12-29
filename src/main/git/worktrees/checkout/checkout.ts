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
export function assertValidBranchName(branch: string): void {
  if (branch.length === 0 || branch.startsWith('-')) {
    throw new Error('invalid_branch_name')
  }
}

export type CheckoutGuards = {
  leaveSubmodules?: boolean
  requireDefaultStat?: boolean
}

const SWITCH_ARGS = ['checkout', '--no-overwrite-ignore']

export async function checkoutUsesMinimalStat(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  await pendingWslDriveCheckoutGitRouting(SWITCH_ARGS, gitOptionsForWorktree(worktreePath, options))
  return runsMinimalStat(SWITCH_ARGS, worktreePath, options)
}

/** Leave conflicting changes to Git; trailing -- disambiguates the branch from pathspecs. */
export async function checkoutBranch(
  worktreePath: string,
  branch: string,
  options: GitRuntimeOptions & CheckoutGuards & { detached?: boolean } = {},
  creation?: BranchSwitchCreation
): Promise<{ skippedPaths: string[] }> {
  assertValidBranchName(branch)
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  // Status never lists ignored files.
  const switchArgs = [...SWITCH_ARGS]
  if (creation?.kind !== 'new') {
    // A full check re-reads a whole WSL drive checkout; status already rechecks watched edits there.
    if (options.requireDefaultStat || !(await checkoutUsesMinimalStat(worktreePath, options))) {
      switchArgs.unshift('-c', 'core.checkStat=default', '-c', 'core.trustctime=true')
    }
    if (options.leaveSubmodules) {
      switchArgs.unshift('-c', 'submodule.recurse=false')
    }
  }
  const args =
    creation?.kind === 'new'
      ? ['checkout', '--no-track', '-b', branch, '--']
      : creation?.kind === 'remote'
        ? [...switchArgs, '--track', '-b', branch, creation.startPoint, '--']
        : [
            ...switchArgs,
            ...(options.detached ? ['--detach', `${branch}^{commit}`] : [branch]),
            '--'
          ]
  const { stderr } = await runWithGitReadCacheInvalidation(() =>
    gitExecFileAsync(args, {
      ...gitOptions,
      // A locked file must fail the checkout, not open a prompt while the switch lock is held.
      ...gitEnvWithoutYesNoPrompt()
    })
  )
  return { skippedPaths: parseCheckoutSkippedPaths(stderr) }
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
