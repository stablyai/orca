import { WorktreeCreateCollisionError } from '../../../../../shared/new-workspace/worktree-create-collision'
import {
  BranchNamespaceConflictError,
  getBranchConflictKind,
  type BranchConflictKind
} from '../../../../git/refs/resolution/repo-branch-conflict'
import { getSelectedReviewBranch } from '../../../../workspaces/creation/selected-review-branch'
import {
  canCheckoutExistingLocalBranch,
  resolveCreateBranchName
} from '../../../../workspaces/creation/worktree-create-branch'
import type { LocalCreateBase } from './local-create-base'
import type { LocalWorktreeCreate } from './local-create-context'

/** A branch the caller chose to open; naming then only looks for a free path. */
export type ReusedBranch = { branchName: string; checkoutExistingBranch: boolean }

export async function resolveReusedBranch(
  create: LocalWorktreeCreate,
  base: LocalCreateBase,
  username: string
): Promise<ReusedBranch | null> {
  const { args } = create
  if (args.branchIntent === 'open-existing-v2') {
    return resolveExplicitlyReusedBranch(create, base, username)
  }
  const isLegacyReuse =
    args.branchIntent === 'open-existing' &&
    args.branchNameOverride &&
    !args.pushTarget &&
    getSelectedReviewBranch(args) === null
  return isLegacyReuse ? resolveLegacyReusedBranch(create, base, username) : null
}

async function resolveLegacyReusedBranch(
  create: LocalWorktreeCreate,
  base: LocalCreateBase,
  username: string
): Promise<ReusedBranch | null> {
  const { repo, gitOptions } = create
  const branchName = await resolveSelectedBranchName(create, username)
  let conflict: BranchConflictKind | null
  try {
    conflict = await getBranchConflictKind(repo.path, branchName, base.baseBranch, gitOptions)
  } catch (error) {
    if (!(error instanceof BranchNamespaceConflictError)) {
      throw error
    }
    conflict = error.conflictKind
  }
  return conflict === null ? { branchName, checkoutExistingBranch: false } : null
}

async function resolveExplicitlyReusedBranch(
  create: LocalWorktreeCreate,
  { baseBranch, remoteTrackingBase }: LocalCreateBase,
  username: string
): Promise<ReusedBranch> {
  const { args, repo, gitOptions } = create
  if (!args.branchNameOverride || args.pushTarget || getSelectedReviewBranch(args)) {
    throw new Error(
      'Reuse branch requires an explicit branch selection without a review push target.'
    )
  }
  const branchName = await resolveSelectedBranchName(create, username)
  if (await canCheckoutExistingLocalBranch(repo.path, branchName, baseBranch, gitOptions, true)) {
    return { branchName, checkoutExistingBranch: true }
  }
  if (remoteTrackingBase?.branch !== branchName) {
    throw new Error(
      `Branch "${branchName}" was not found locally. Select its remote branch again, or turn off Reuse branch.`
    )
  }
  if (await getBranchConflictKind(repo.path, branchName, remoteTrackingBase.ref, gitOptions)) {
    throw new WorktreeCreateCollisionError(
      `Cannot reuse branch "${branchName}" because its name conflicts with an existing branch. Choose a different branch or turn off Reuse branch.`
    )
  }
  return { branchName, checkoutExistingBranch: false }
}

function resolveSelectedBranchName(
  { args, repo, branchSafeName, settings, gitOptions }: LocalWorktreeCreate,
  username: string
): Promise<string> {
  return resolveCreateBranchName(
    repo.path,
    args.branchNameOverride,
    branchSafeName,
    settings,
    username,
    gitOptions
  )
}
