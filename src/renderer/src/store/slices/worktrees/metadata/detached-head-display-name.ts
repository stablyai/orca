import type { Worktree } from '../../../../../../shared/worktree/types'
import { branchName } from '@/lib/source-control/branches/branch-name'

export const detachedHeadAutoDerivedDisplayNames = new Map<string, string>()

export function forgetDetachedHeadAutoDerivedDisplayName(worktreeId: string): void {
  detachedHeadAutoDerivedDisplayNames.delete(worktreeId)
}

/** Re-derive automatic titles on a branch/head patch the way a full listing would; records detach-time names. */
export function deriveGitIdentityDisplayName(
  worktree: Worktree,
  worktreeId: string,
  nextBranch: string,
  identityBranch: string | null | undefined
): string {
  const currentBranchName = branchName(worktree.branch)
  const nextBranchName = branchName(nextBranch)
  const wasAutoDerived =
    worktree.displayNameMode === 'automatic' ||
    (worktree.displayNameMode === undefined &&
      worktree.cliProvenance?.kind !== 'created-by-cli' &&
      worktree.displayName === currentBranchName)
  const wasDetachedAutoDerived =
    worktree.displayNameMode !== 'fixed' &&
    currentBranchName === '' &&
    nextBranchName !== '' &&
    detachedHeadAutoDerivedDisplayNames.get(worktreeId) === worktree.displayName
  const nextDisplayName =
    (wasAutoDerived || wasDetachedAutoDerived) && nextBranchName
      ? nextBranchName
      : worktree.displayName
  // A symbolic ref outside refs/heads has no local name, same as a detached HEAD.
  const landedOnNonBranchRef = nextBranch !== '' && nextBranchName === ''
  const rememberedTitle = detachedHeadAutoDerivedDisplayNames.get(worktreeId)
  // An empty branch is a real detached HEAD, so it is not landedOnNonBranchRef.
  const keepRememberedNamelessTitle =
    nextBranchName === '' &&
    worktree.displayNameMode !== 'fixed' &&
    rememberedTitle === worktree.displayName
  if ((identityBranch === null || landedOnNonBranchRef) && wasAutoDerived) {
    detachedHeadAutoDerivedDisplayNames.set(worktreeId, worktree.displayName)
  } else if (
    identityBranch !== undefined &&
    !landedOnNonBranchRef &&
    !keepRememberedNamelessTitle
  ) {
    detachedHeadAutoDerivedDisplayNames.delete(worktreeId)
  }
  return nextDisplayName
}
