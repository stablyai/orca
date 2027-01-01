import { ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX } from '#shared/worktree/removal/archive-hook-removal-gate'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type { NestedWorktreeRemovalApproval } from '#shared/worktree/removal/nested-removal'
import { composeWorktreeId } from '#shared/worktree/id'
import { keptForCheckoutAtPath, type RemoveWorktreeResult } from '#shared/worktree/create-types'
import { branchRecoveryWarning } from '../../git/worktrees/removal/branch-recovery-error'
import {
  assertWorktreeUnlockedForRemoval,
  LOCKED_WORKTREE_REMOVAL_PREFIX,
  PARTIAL_WORKTREE_REMOVAL_WARNING,
  worktreeRemovalDiagnostic
} from '#shared/worktree/removal/removal'
import { StructuredSessionTeardownRefusedError } from '#shared/worktree/removal/structured-session-teardown-refusal'
import { errorMessage } from '#shared/errors/error-message'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  containsPath,
  getPathOps,
  type WorktreeRemovalHomeAuthority
} from './worktree-removal-home-guard'
import { getRegisteredDeletableWorktree } from './worktree-removal-safety'

export function getNestedWorktreeRemovalPlan(args: {
  repoPath: string
  worktreePath: string
  worktrees: readonly GitWorktreeInfo[]
  home: WorktreeRemovalHomeAuthority
}): GitWorktreeInfo[] {
  const nested = args.worktrees.filter(
    (item) =>
      !areWorktreePathsEqual(item.path, args.worktreePath) &&
      containsPath(args.worktreePath, item.path, getPathOps(args.worktreePath, item.path))
  )
  const targets = [
    ...nested.sort((left, right) => right.path.length - left.path.length),
    ...args.worktrees.filter((item) => areWorktreePathsEqual(item.path, args.worktreePath))
  ]
  let remaining = args.worktrees
  for (const target of targets) {
    const registered = getRegisteredDeletableWorktree(
      args.repoPath,
      target.path,
      remaining,
      args.home
    )
    assertWorktreeUnlockedForRemoval(registered)
    remaining = remaining.filter((item) => !areWorktreePathsEqual(item.path, target.path))
  }
  if (!targets.some((target) => areWorktreePathsEqual(target.path, args.worktreePath))) {
    throw new Error(`Refusing to delete unregistered worktree path: ${args.worktreePath}`)
  }
  return targets
}

export function assertNestedWorktreeRemovalApproval(
  plan: readonly GitWorktreeInfo[],
  approved: readonly NestedWorktreeRemovalApproval[]
): void {
  if (
    plan.length !== approved.length ||
    plan.some(
      (target) =>
        !approved.some(
          (item) =>
            areWorktreePathsEqual(item.path, target.path) &&
            item.head === target.head &&
            item.branch === target.branch &&
            (!item.checkoutId || !target.checkoutId || item.checkoutId === target.checkoutId)
        )
    )
  ) {
    throw new Error(
      'The nested worktree list or its branches changed. Review the worktrees again before deleting.'
    )
  }
}

/** The ids the person reviewed: a fresh listing may lack one that a later check can still read. */
export function withReviewedCheckoutIds(
  plan: readonly GitWorktreeInfo[],
  approved: readonly NestedWorktreeRemovalApproval[]
): GitWorktreeInfo[] {
  return plan.map((target) => ({
    ...target,
    checkoutId:
      approved.find((item) => areWorktreePathsEqual(item.path, target.path))?.checkoutId ??
      target.checkoutId
  }))
}

export type NestedWorktreeChildrenRemovalResult = Pick<
  RemoveWorktreeResult,
  | 'nestedPreservedBranches'
  | 'nestedBranchRecoveries'
  | 'replacementCheckoutAtPath'
  | 'replacementCheckoutUnconfirmed'
>

function nestedBranchContext(
  { nestedPreservedBranches, nestedBranchRecoveries }: NestedWorktreeChildrenRemovalResult,
  when: 'earlier' | 'nested'
): string {
  const kept = nestedPreservedBranches?.length
    ? ` Branches kept after ${when} deletions: ${nestedPreservedBranches.map((item) => item.branchName).join(', ')}.`
    : ''
  const warnings = nestedBranchRecoveries?.map(branchRecoveryWarning).join(' ')
  return warnings ? `${kept} ${warnings}` : kept
}

/** Deletes a plan's nested children deepest-first, stopping at the first failure or replacement checkout. */
export async function removeNestedWorktreePlanChildren(
  repoId: string,
  plan: readonly GitWorktreeInfo[],
  removeChild: (worktreeId: string, child: GitWorktreeInfo) => Promise<RemoveWorktreeResult>
): Promise<NestedWorktreeChildrenRemovalResult> {
  const children: NestedWorktreeChildrenRemovalResult = {}
  for (const child of plan.slice(0, -1)) {
    const worktreeId = composeWorktreeId(repoId, child.path)
    try {
      const result = await removeChild(worktreeId, child)
      if (result.branchRecovery) {
        ;(children.nestedBranchRecoveries ??= []).push({ worktreeId, ...result.branchRecovery })
      }
      if (result.replacementCheckoutAtPath) {
        return { ...children, ...keptForCheckoutAtPath(result) }
      }
      if (result.preservedBranch) {
        ;(children.nestedPreservedBranches ??= []).push({ worktreeId, ...result.preservedBranch })
      }
    } catch (error) {
      const context = `Could not delete nested worktree ${child.path}`
      const reason = errorMessage(error)
      const verdict = worktreeRemovalDiagnostic(reason)
      // A lock reason and an archive log can quote each other. Send the verdict before the path.
      const detail =
        verdict === PARTIAL_WORKTREE_REMOVAL_WARNING ||
        verdict === ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX ||
        verdict === LOCKED_WORKTREE_REMOVAL_PREFIX
          ? `${reason} ${context}.`
          : `${context}: ${reason}`
      throw new Error(`${detail}${nestedBranchContext(children, 'earlier')}`, { cause: error })
    }
  }
  return children
}

/** Names nested deletions that already happened when the parent's own delete fails. */
export function withNestedBranchContext(
  error: unknown,
  children: NestedWorktreeChildrenRemovalResult
): unknown {
  const context = nestedBranchContext(children, 'nested')
  if (!context) {
    return error
  }
  const message = `${errorMessage(error)}${context}`
  // The parent's own gate refused; keep its proof. A child's refusal above stays a plain Error.
  if (error instanceof StructuredSessionTeardownRefusedError) {
    const refusal = new StructuredSessionTeardownRefusedError(message, error.data.observation, {
      cause: error
    })
    if (children.nestedBranchRecoveries) {
      refusal.data.nestedBranchRecoveries = children.nestedBranchRecoveries
    }
    return refusal
  }
  return new Error(message, { cause: error })
}
